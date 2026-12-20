'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { URL } = require('url');
const { createStore } = require('./store');
const { signHs256, verifyHs256, sha256Hex, randomId } = require('./jwt');

const ALLOWED_OPERATIONS = new Set([
  'read_prices',
  'read_stock',
  'negotiate',
  'sign_precontract',
  'request_return',
  'confirm_payment',
]);
const ALLOWED_PROVIDERS = new Set(['sber_id', 'yandex_id', 'gosuslugi', 'oidc']);
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/passport/confirm': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
};
const EMAIL_TTL_MS = 30 * 60 * 1000;
const DEFAULT_PASSPORT_TTL_SEC = 365 * 24 * 60 * 60;

function issuanceUrl() {
  return process.env.UNION_ISSUANCE_URL || 'https://union.example/passport';
}

function nowIso() {
  return new Date().toISOString();
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function isEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function sendStatic(res, spec) {
  const filePath = path.join(PUBLIC_DIR, spec.file);
  fs.readFile(filePath, (err, data) => {
    if (err) {
      sendJson(res, 404, { error: 'not_found' });
      return;
    }
    res.writeHead(200, {
      'Content-Type': spec.type,
      'Cache-Control': 'no-store',
    });
    res.end(data);
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(Object.assign(new Error('payload_too_large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('invalid_json'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function denyMissingPassport() {
  return {
    valid: false,
    status: null,
    passport_id: null,
    agent_id: null,
    mandate: null,
    reputation_summary: null,
    reason: 'passport_missing',
    decision: 'default_deny',
    verification_hint: 'доступно с верификацией',
    passport_issuance_url: issuanceUrl(),
    action_allowed: false,
    escalation_required: false,
  };
}

function reputationSummary(rep) {
  if (!rep) {
    return { contacts: 0, accepted: 0, rejected: 0, violations: 0 };
  }
  return {
    contacts: rep.contacts,
    accepted: rep.accepted,
    rejected: rep.rejected,
    violations: rep.violations,
  };
}

function ensureReputation(state, passport) {
  const key = passport.passport_id;
  if (!state.reputation[key]) {
    state.reputation[key] = {
      agent_id: passport.agent_id,
      passport_id: passport.passport_id,
      contacts: 0,
      accepted: 0,
      rejected: 0,
      violations: 0,
      history: [],
    };
  }
  return state.reputation[key];
}

function recordReputation(rep, action, result) {
  rep.contacts += 1;
  if (result === 'accepted') rep.accepted += 1;
  if (result === 'rejected') rep.rejected += 1;
  if (result === 'violation') {
    rep.rejected += 1;
    rep.violations += 1;
  }
  rep.history.push({ at: nowIso(), action: action || null, result });
}

function parseAmount(amount) {
  if (amount == null) return null;
  if (typeof amount === 'object' && amount.amount != null) {
    const n = Number(amount.amount);
    return Number.isFinite(n) ? n : NaN;
  }
  const n = Number(amount);
  return Number.isFinite(n) ? n : NaN;
}

function mandateLimitAmount(mandate) {
  const raw = mandate && mandate.limits && mandate.limits.max_amount;
  if (!raw) return null;
  return parseAmount(raw);
}

function createRegistryApp(options = {}) {
  const store = options.store || createStore({ persistPath: options.persistPath });

  function persist() {
    store.save();
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (req.method === 'GET' && pathname === '/health') {
      sendJson(res, 200, { ok: true, service: 'union-registry', contour: 'soyuz' });
      return;
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && STATIC_FILES[pathname]) {
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'Content-Type': STATIC_FILES[pathname].type,
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }
      sendStatic(res, STATIC_FILES[pathname]);
      return;
    }

    if (req.method === 'POST' && pathname === '/v1/onboarding/email/start') {
      const body = await readBody(req);
      return startEmail(body, res);
    }
    if (req.method === 'POST' && pathname === '/v1/onboarding/email/confirm') {
      const body = await readBody(req);
      return confirmEmail(body, req, res);
    }
    if (req.method === 'POST' && pathname === '/v1/onboarding/external-id/callback') {
      const body = await readBody(req);
      return bindExternalId(body, res);
    }
    if (req.method === 'POST' && pathname === '/v1/passports') {
      const body = await readBody(req);
      return issuePassport(body, res);
    }
    if (req.method === 'POST' && pathname === '/v1/passports/verify') {
      const body = await readBody(req);
      return verifyPassport(body, res);
    }
    const revokeMatch = pathname.match(/^\/v1\/passports\/([^/]+)\/revoke$/);
    if (req.method === 'POST' && revokeMatch) {
      const body = await readBody(req);
      return revokePassport(decodeURIComponent(revokeMatch[1]), body, res);
    }
    if (req.method === 'POST' && pathname === '/v1/disclosures') {
      const body = await readBody(req);
      return requestDisclosure(body, res);
    }
    if (req.method === 'GET' && pathname === '/v1/disclosures/log') {
      return sendJson(res, 200, {
        valid_chain: store.audit.verifyChain(),
        length: store.audit.list().length,
        entries: store.audit.list(),
      });
    }
    const publicAgentMatch = pathname.match(/^\/v1\/registry\/agents\/([^/]+)$/);
    if (req.method === 'GET' && publicAgentMatch) {
      return publicAgentCard(decodeURIComponent(publicAgentMatch[1]), res);
    }

    sendJson(res, 404, { error: 'not_found' });
  }

  function startEmail(body, res) {
    const email = normalizeEmail(body.email);
    if (!isEmail(email)) {
      sendJson(res, 400, { error: 'invalid_email' });
      return;
    }
    const state = store.getState();
    for (const session of Object.values(state.sessions)) {
      if (session.email === email && !session.email_verified && session.confirm_token) {
        session.confirm_token = null;
        session.invalidated = true;
      }
    }
    const session_id = randomId('ses');
    const confirm_token = randomId('cfm');
    const created_at = nowIso();
    const expires_at = new Date(Date.now() + EMAIL_TTL_MS).toISOString();
    state.sessions[session_id] = {
      session_id,
      email,
      confirm_token,
      email_verified: false,
      consent: null,
      external_id_ref: null,
      created_at,
      expires_at,
      used_for_passport: false,
    };
    persist();
    sendJson(res, 200, {
      session_id,
      email,
      expires_at,
      delivery: 'email_link',
      confirm_token,
    });
  }

  function confirmEmail(body, req, res) {
    const token = body.token;
    if (!token) {
      sendJson(res, 400, { error: 'token_required' });
      return;
    }
    if (body.consent !== 'agent_ownership_confirmed') {
      sendJson(res, 400, { error: 'consent_required' });
      return;
    }
    const state = store.getState();
    const session = Object.values(state.sessions).find((item) => item.confirm_token === token);
    if (!session) {
      sendJson(res, 400, { error: 'invalid_or_used_token' });
      return;
    }
    if (Date.parse(session.expires_at) <= Date.now()) {
      sendJson(res, 400, { error: 'token_expired' });
      return;
    }
    const metadata = body.session_metadata || {};
    const timestamp = nowIso();
    session.email_verified = true;
    session.email_verified_at = timestamp;
    session.confirm_token = null;
    session.consent = {
      code: 'agent_ownership_confirmed',
      timestamp,
      session_id: session.session_id,
      ip_hash: metadata.ip ? `sha256:${sha256Hex(String(metadata.ip))}` : null,
      user_agent: metadata.user_agent || req.headers['user-agent'] || null,
    };
    persist();
    sendJson(res, 200, {
      session_id: session.session_id,
      email_verified: true,
      consent: {
        code: session.consent.code,
        timestamp: session.consent.timestamp,
      },
      next: 'external_id',
    });
  }

  function bindExternalId(body, res) {
    const state = store.getState();
    const session = state.sessions[body.session_id];
    if (!session) {
      sendJson(res, 404, { error: 'session_not_found' });
      return;
    }
    if (!session.email_verified || !session.consent) {
      sendJson(res, 400, { error: 'email_not_verified' });
      return;
    }
    if (!ALLOWED_PROVIDERS.has(body.provider)) {
      sendJson(res, 400, { error: 'unsupported_provider' });
      return;
    }
    if (!body.subject) {
      sendJson(res, 400, { error: 'subject_required' });
      return;
    }
    const bound_at = nowIso();
    session.external_id_ref = {
      provider: body.provider,
      subject_hash: `sha256:${sha256Hex(`${body.provider}:${body.subject}`)}`,
      bound_at,
    };
    persist();
    sendJson(res, 200, {
      session_id: session.session_id,
      external_id_bound: true,
      external_id_ref: session.external_id_ref,
      next: 'issue_passport',
    });
  }

  function issuePassport(body, res) {
    const state = store.getState();
    const session = state.sessions[body.session_id];
    if (!session) {
      sendJson(res, 404, { error: 'session_not_found' });
      return;
    }
    if (!session.email_verified || !session.consent) {
      sendJson(res, 400, { error: 'email_not_verified' });
      return;
    }
    if (!session.external_id_ref) {
      sendJson(res, 400, { error: 'external_id_required' });
      return;
    }
    const operations = Array.isArray(body.mandate && body.mandate.operations)
      ? body.mandate.operations
      : [];
    if (operations.length === 0 || operations.some((op) => !ALLOWED_OPERATIONS.has(op))) {
      sendJson(res, 400, { error: 'invalid_mandate' });
      return;
    }
    const label = body.agent && body.agent.label;
    if (!label) {
      sendJson(res, 400, { error: 'agent_label_required' });
      return;
    }

    let account = state.emailIndex[session.email]
      ? state.accounts[state.emailIndex[session.email]]
      : null;
    if (!account) {
      account = {
        account_id: randomId('acc'),
        email: session.email,
        email_verified: true,
        email_verified_at: session.email_verified_at,
        external_id_ref: session.external_id_ref,
        status: 'active',
        created_at: nowIso(),
        consent: session.consent,
      };
      state.accounts[account.account_id] = account;
      state.emailIndex[session.email] = account.account_id;
    } else {
      account.external_id_ref = session.external_id_ref;
      account.email_verified = true;
      account.consent = session.consent;
    }

    const agent = {
      agent_id: randomId('agt'),
      account_id: account.account_id,
      label,
      description: (body.agent && body.agent.description) || '',
      model_hint: (body.agent && body.agent.model_hint) || null,
      status: 'active',
      created_at: nowIso(),
    };
    state.agents[agent.agent_id] = agent;

    const mandate = {
      mandate_id: randomId('mnd'),
      agent_id: agent.agent_id,
      operations: operations.slice(),
      limits: (body.mandate && body.mandate.limits) || {},
      payment_requires_human: true,
      created_at: nowIso(),
    };
    state.mandates[mandate.mandate_id] = mandate;

    const ttl = Number(body.ttl_seconds) > 0 ? Number(body.ttl_seconds) : DEFAULT_PASSPORT_TTL_SEC;
    const issuedAtMs = Date.now();
    const issued_at = new Date(issuedAtMs).toISOString();
    const expires_at = new Date(issuedAtMs + ttl * 1000).toISOString();
    const passport_id = randomId('psp');
    const iat = Math.floor(issuedAtMs / 1000);
    const exp = iat + ttl;
    const jwtPayload = {
      iss: 'union-passport',
      sub: passport_id,
      jti: randomId('jti'),
      iat,
      exp,
      account_ref: account.account_id,
      agent_id: agent.agent_id,
      mandate: {
        operations: mandate.operations,
        limits: mandate.limits,
        payment_requires_human: true,
      },
      ext_id_provider: session.external_id_ref.provider,
      ver: 1,
    };
    const token = signHs256(jwtPayload);
    const passport = {
      passport_id,
      account_id: account.account_id,
      agent_id: agent.agent_id,
      mandate: {
        mandate_id: mandate.mandate_id,
        operations: mandate.operations,
        limits: mandate.limits,
        payment_requires_human: true,
      },
      external_id_ref: {
        provider: session.external_id_ref.provider,
        subject_hash: session.external_id_ref.subject_hash,
      },
      status: 'active',
      issued_at,
      expires_at,
      signature: { alg: 'HS256', kid: 'union-mvp-hs256-1', jwt: token },
      revoked_at: null,
      revoke_reason: null,
    };
    state.passports[passport_id] = passport;
    state.registry.passports[passport_id] = {
      status: 'active',
      agent_id: agent.agent_id,
      account_id: account.account_id,
      expires_at,
    };
    store.touchRegistry();
    session.used_for_passport = true;
    persist();

    sendJson(res, 201, {
      passport_id,
      status: 'active',
      account_id: account.account_id,
      agent_id: agent.agent_id,
      mandate: passport.mandate,
      issued_at,
      expires_at,
      token,
      registry: { passport_id, status: 'active' },
    });
  }

  function verifyPassport(body, res) {
    const token = body.token || body.jwt || body.passport || '';
    if (!token) {
      sendJson(res, 200, denyMissingPassport());
      return;
    }

    const checked = verifyHs256(token);
    if (!checked.ok) {
      const expired = checked.reason === 'passport_expired';
      sendJson(res, 200, {
        valid: false,
        status: expired ? 'expired' : null,
        passport_id: checked.payload ? checked.payload.sub : null,
        agent_id: checked.payload ? checked.payload.agent_id : null,
        mandate: checked.payload ? checked.payload.mandate : null,
        reputation_summary: null,
        reason: checked.reason,
        action_allowed: false,
        escalation_required: false,
      });
      if (expired && checked.payload && checked.payload.sub) {
        markExpired(checked.payload.sub);
      }
      return;
    }

    const state = store.getState();
    const passport = state.passports[checked.payload.sub];
    if (!passport) {
      sendJson(res, 200, {
        valid: false,
        status: null,
        passport_id: checked.payload.sub,
        agent_id: checked.payload.agent_id,
        mandate: checked.payload.mandate,
        reputation_summary: null,
        reason: 'passport_unknown',
        action_allowed: false,
        escalation_required: false,
      });
      return;
    }

    if (passport.status === 'revoked') {
      const rep = ensureReputation(state, passport);
      recordReputation(rep, body.action, 'rejected');
      persist();
      sendJson(res, 200, {
        valid: false,
        status: 'revoked',
        passport_id: passport.passport_id,
        agent_id: passport.agent_id,
        mandate: passport.mandate,
        reputation_summary: reputationSummary(rep),
        reason: 'passport_revoked',
        action_allowed: false,
        escalation_required: false,
      });
      return;
    }

    if (passport.status === 'expired' || Date.parse(passport.expires_at) <= Date.now()) {
      markExpired(passport.passport_id);
      const fresh = store.getState().passports[passport.passport_id];
      const rep = ensureReputation(store.getState(), fresh);
      recordReputation(rep, body.action, 'rejected');
      persist();
      sendJson(res, 200, {
        valid: false,
        status: 'expired',
        passport_id: fresh.passport_id,
        agent_id: fresh.agent_id,
        mandate: fresh.mandate,
        reputation_summary: reputationSummary(rep),
        reason: 'passport_expired',
        action_allowed: false,
        escalation_required: false,
      });
      return;
    }

    const action = body.action || null;
    const mandate = passport.mandate;
    const rep = ensureReputation(state, passport);

    if (action && !ALLOWED_OPERATIONS.has(action)) {
      recordReputation(rep, action, 'violation');
      persist();
      sendJson(res, 200, {
        valid: true,
        status: 'active',
        passport_id: passport.passport_id,
        agent_id: passport.agent_id,
        mandate,
        reputation_summary: reputationSummary(rep),
        reason: 'mandate_forbids_action',
        action_allowed: false,
        escalation_required: false,
      });
      return;
    }

    if (action && !mandate.operations.includes(action)) {
      recordReputation(rep, action, 'rejected');
      persist();
      sendJson(res, 200, {
        valid: true,
        status: 'active',
        passport_id: passport.passport_id,
        agent_id: passport.agent_id,
        mandate,
        reputation_summary: reputationSummary(rep),
        reason: 'mandate_forbids_action',
        action_allowed: false,
        escalation_required: false,
      });
      return;
    }

    if (body.amount != null) {
      const requested = parseAmount(body.amount);
      const limit = mandateLimitAmount(mandate);
      if (!Number.isFinite(requested) || (limit != null && requested > limit)) {
        recordReputation(rep, action, 'rejected');
        persist();
        sendJson(res, 200, {
          valid: true,
          status: 'active',
          passport_id: passport.passport_id,
          agent_id: passport.agent_id,
          mandate,
          reputation_summary: reputationSummary(rep),
          reason: 'limit_exceeded',
          action_allowed: false,
          escalation_required: false,
        });
        return;
      }
    }

    if (action === 'confirm_payment') {
      recordReputation(rep, action, 'rejected');
      persist();
      sendJson(res, 200, {
        valid: true,
        status: 'active',
        passport_id: passport.passport_id,
        agent_id: passport.agent_id,
        mandate,
        reputation_summary: reputationSummary(rep),
        reason: 'human_escalation_required',
        action_allowed: false,
        escalation_required: true,
      });
      return;
    }

    recordReputation(rep, action, 'accepted');
    persist();
    sendJson(res, 200, {
      valid: true,
      status: 'active',
      passport_id: passport.passport_id,
      agent_id: passport.agent_id,
      mandate,
      reputation_summary: reputationSummary(rep),
      reason: action ? 'ok' : 'ok',
      action_allowed: true,
      escalation_required: false,
    });
  }

  function publicAgentCard(agentId, res) {
    const state = store.getState();
    const passport = Object.values(state.passports).find((item) => item.agent_id === agentId);
    if (!passport) {
      sendJson(res, 404, { error: 'not_found' });
      return;
    }
    let status = passport.status;
    if (status !== 'revoked' && (status === 'expired' || Date.parse(passport.expires_at) <= Date.now())) {
      status = 'expired';
    }
    sendJson(res, 200, {
      agent_id: passport.agent_id,
      status,
      issued_at: passport.issued_at,
    });
  }

  function markExpired(passportId) {
    const state = store.getState();
    const passport = state.passports[passportId];
    if (!passport || passport.status === 'revoked') return;
    passport.status = 'expired';
    if (state.registry.passports[passportId]) {
      state.registry.passports[passportId].status = 'expired';
    }
    store.touchRegistry();
    persist();
  }

  function revokePassport(passportId, body, res) {
    const state = store.getState();
    const passport = state.passports[passportId];
    if (!passport) {
      sendJson(res, 404, { error: 'passport_not_found' });
      return;
    }
    if (passport.status !== 'revoked') {
      passport.status = 'revoked';
      passport.revoked_at = nowIso();
      passport.revoke_reason = body.reason || 'unspecified';
      state.registry.passports[passportId] = {
        ...(state.registry.passports[passportId] || {}),
        status: 'revoked',
        agent_id: passport.agent_id,
        account_id: passport.account_id,
        expires_at: passport.expires_at,
      };
      state.registry.revocations.push({
        passport_id: passportId,
        revoked_at: passport.revoked_at,
        reason: passport.revoke_reason,
        actor: body.actor || 'union',
      });
      store.touchRegistry();
      persist();
    }
    sendJson(res, 200, {
      passport_id: passport.passport_id,
      status: 'revoked',
      revoked_at: passport.revoked_at,
      reason: passport.revoke_reason,
    });
  }

  function requestDisclosure(body, res) {
    const requester = body.requester || null;
    const basis = typeof body.basis === 'string' ? body.basis.trim() : '';
    const fields = Array.isArray(body.fields) ? body.fields : [];
    const passport_id = body.passport_id || null;
    const case_id = body.case_id || null;

    const logAttempt = (result) => {
      store.audit.append({
        occurred_at: nowIso(),
        requester,
        case_id,
        basis: basis || null,
        passport_id,
        fields_requested: fields,
        result,
      });
      persist();
    };

    if (!basis) {
      logAttempt('denied_missing_basis');
      sendJson(res, 400, {
        granted: false,
        error: 'basis_required',
        logged: true,
      });
      return;
    }
    if (!requester || !requester.id) {
      logAttempt('denied_missing_requester');
      sendJson(res, 400, {
        granted: false,
        error: 'requester_required',
        logged: true,
      });
      return;
    }
    if (!passport_id) {
      logAttempt('denied_missing_passport');
      sendJson(res, 400, {
        granted: false,
        error: 'passport_id_required',
        logged: true,
      });
      return;
    }

    const state = store.getState();
    const passport = state.passports[passport_id];
    if (!passport) {
      logAttempt('denied_unknown_passport');
      sendJson(res, 404, {
        granted: false,
        error: 'passport_not_found',
        logged: true,
      });
      return;
    }
    const account = state.accounts[passport.account_id];
    const allowedFields = new Set(['email', 'external_id_ref', 'account_id', 'agent_id']);
    const disclosed = {};
    for (const field of fields) {
      if (!allowedFields.has(field)) continue;
      if (field === 'email') disclosed.email = account.email;
      if (field === 'account_id') disclosed.account_id = account.account_id;
      if (field === 'agent_id') disclosed.agent_id = passport.agent_id;
      if (field === 'external_id_ref') disclosed.external_id_ref = passport.external_id_ref;
    }
    logAttempt('granted');
    sendJson(res, 200, {
      disclosure_id: randomId('dsc'),
      passport_id,
      granted: true,
      fields: disclosed,
      logged: true,
    });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      const status = err.status || 500;
      sendJson(res, status, { error: err.message || 'internal_error' });
    });
  });

  return { server, store };
}

function startServer(options = {}) {
  const port = Number(options.port != null ? options.port : process.env.PORT || 4000);
  const app = createRegistryApp(options);
  return new Promise((resolve) => {
    app.server.listen(port, '0.0.0.0', () => {
      const address = app.server.address();
      resolve({ ...app, port: address.port });
    });
  });
}

if (require.main === module) {
  startServer().then(({ port }) => {
    process.stdout.write(`union-registry listening on ${port}\n`);
  });
}

module.exports = {
  createRegistryApp,
  startServer,
  ALLOWED_OPERATIONS,
  ALLOWED_PROVIDERS,
};
