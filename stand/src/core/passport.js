'use strict';

const fs = require('fs');
const path = require('path');

const REQUIRED_FIELDS = [
  'passport_version',
  'agent_id',
  'agent',
  'operator',
  'principal',
  'trust',
  'status',
  'issued_by',
  'issued_at',
  'expires_at',
];

function loadDemoPassport(filePath) {
  const resolved =
    filePath || path.join(__dirname, '..', '..', 'config', 'demo-passport.json');
  return JSON.parse(fs.readFileSync(resolved, 'utf8'));
}

function parsePassport(input) {
  if (!input) return null;
  if (typeof input === 'object') return input;
  const raw = String(input).trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (err) {
    const decoded = Buffer.from(raw, 'base64').toString('utf8');
    return JSON.parse(decoded);
  }
}

/**
 * Минимальная проверка структуры паспорта агента (ECONOMI-002 §4).
 * Криптографическая проверка Ed25519 на стенде не выполняется.
 */
function validatePassport(passport, now = new Date()) {
  if (!passport || typeof passport !== 'object') {
    return {
      ok: false,
      trust: 'anonymous',
      reason: 'passport_missing',
    };
  }

  for (const field of REQUIRED_FIELDS) {
    if (passport[field] == null) {
      return { ok: false, trust: 'anonymous', reason: `passport_missing_field:${field}` };
    }
  }

  if (!passport.agent?.name || !passport.agent_id) {
    return { ok: false, trust: 'anonymous', reason: 'passport_agent_incomplete' };
  }

  if (passport.status !== 'active') {
    return { ok: false, trust: passport.trust?.level || 'anonymous', reason: `passport_${passport.status}` };
  }

  const expires = Date.parse(passport.expires_at);
  if (Number.isFinite(expires) && expires < now.getTime()) {
    return { ok: false, trust: passport.trust?.level || 'anonymous', reason: 'passport_expired' };
  }

  const trust = passport.trust?.level || 'anonymous';
  return {
    ok: true,
    trust,
    reason: 'passport_valid',
    actor: {
      agent_id: passport.agent_id,
      principal_id: passport.principal?.principal_id || null,
      mandate_id: passport.principal?.delegation?.mandate_id || null,
    },
  };
}

module.exports = {
  loadDemoPassport,
  parsePassport,
  validatePassport,
};
