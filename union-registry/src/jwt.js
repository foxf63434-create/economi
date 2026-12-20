'use strict';

const crypto = require('crypto');

const DEFAULT_DEV_SECRET = 'union-registry-dev-secret-do-not-use-in-prod';

function getSecret() {
  return process.env.UNION_JWT_SECRET || DEFAULT_DEV_SECRET;
}

function b64urlJson(value) {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function parseB64urlJson(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

function signHs256(payload, secret = getSecret()) {
  const header = { alg: 'HS256', typ: 'JWT', kid: 'union-mvp-hs256-1' };
  const encodedHeader = b64urlJson(header);
  const encodedPayload = b64urlJson(payload);
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto.createHmac('sha256', secret).update(signingInput).digest('base64url');
  return `${signingInput}.${signature}`;
}

function verifyHs256(token, secret = getSecret()) {
  if (typeof token !== 'string' || token.trim() === '') {
    return { ok: false, reason: 'passport_missing' };
  }
  const parts = token.split('.');
  if (parts.length !== 3) {
    return { ok: false, reason: 'passport_malformed' };
  }
  const [encodedHeader, encodedPayload, signature] = parts;
  let header;
  let payload;
  try {
    header = parseB64urlJson(encodedHeader);
    payload = parseB64urlJson(encodedPayload);
  } catch {
    return { ok: false, reason: 'passport_malformed' };
  }
  if (!header || header.alg !== 'HS256') {
    return { ok: false, reason: 'passport_malformed' };
  }
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const expected = crypto.createHmac('sha256', secret).update(signingInput).digest();
  let actual;
  try {
    actual = Buffer.from(signature, 'base64url');
  } catch {
    return { ok: false, reason: 'passport_malformed' };
  }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    return { ok: false, reason: 'passport_bad_signature' };
  }
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp === 'number' && now >= payload.exp) {
    return { ok: false, reason: 'passport_expired', payload, header };
  }
  return { ok: true, payload, header };
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function randomId(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

module.exports = {
  DEFAULT_DEV_SECRET,
  getSecret,
  signHs256,
  verifyHs256,
  sha256Hex,
  randomId,
};
