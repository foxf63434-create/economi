'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('../src/server');
const { hashEntry, GENESIS_HASH } = require('../src/audit');

async function jsonRequest(base, method, path, body, headers = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

async function onboardAndIssue(base, email = `owner-${Date.now()}@example.ru`) {
  const start = await jsonRequest(base, 'POST', '/v1/onboarding/email/start', { email });
  assert.equal(start.status, 200);
  const confirm = await jsonRequest(base, 'POST', '/v1/onboarding/email/confirm', {
    token: start.data.confirm_token,
    consent: 'agent_ownership_confirmed',
    session_metadata: { user_agent: 'union-test', ip: '203.0.113.10' },
  });
  assert.equal(confirm.status, 200);
  const bind = await jsonRequest(base, 'POST', '/v1/onboarding/external-id/callback', {
    session_id: start.data.session_id,
    provider: 'sber_id',
    subject: 'stable-sub-1',
    state: 'test',
  });
  assert.equal(bind.status, 200);
  const issued = await jsonRequest(base, 'POST', '/v1/passports', {
    session_id: start.data.session_id,
    agent: { label: 'Закупщик', description: 'Читает цены и остатки' },
    mandate: {
      operations: ['read_prices', 'read_stock', 'sign_precontract', 'confirm_payment'],
      limits: { max_amount: { amount: '15000.00', currency: 'RUB' } },
    },
  });
  return { start, confirm, bind, issued };
}

describe('union-registry', () => {
  let ctx;
  let base;

  before(async () => {
    ctx = await startServer({ port: 0, persistPath: null });
    base = `http://127.0.0.1:${ctx.port}`;
  });

  after(async () => {
    await new Promise((resolve, reject) => {
      ctx.server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('GET /health returns ok', async () => {
    const res = await jsonRequest(base, 'GET', '/health');
    assert.equal(res.status, 200);
    assert.equal(res.data.ok, true);
  });

  it('issues an active passport after zero-touch onboarding', async () => {
    const { issued } = await onboardAndIssue(base, 'issue@example.ru');
    assert.equal(issued.status, 201);
    assert.equal(issued.data.status, 'active');
    assert.ok(issued.data.passport_id);
    assert.ok(issued.data.token);
    assert.equal(issued.data.token.split('.').length, 3);
    assert.deepEqual(issued.data.mandate.operations, [
      'read_prices',
      'read_stock',
      'sign_precontract',
      'confirm_payment',
    ]);
    assert.equal(issued.data.registry.status, 'active');
    const payload = JSON.parse(Buffer.from(issued.data.token.split('.')[1], 'base64url').toString('utf8'));
    assert.equal(payload.iss, 'union-passport');
    assert.equal(payload.sub, issued.data.passport_id);
    assert.equal(payload.agent_id, issued.data.agent_id);
    assert.equal(payload.ext_id_provider, 'sber_id');
    assert.equal(payload.ver, 1);
    assert.ok(payload.account_ref);
    assert.ok(payload.jti);
    assert.ok(payload.mandate);
  });

  it('verifies an active passport in one call for an allowed action', async () => {
    const { issued } = await onboardAndIssue(base, 'verify@example.ru');
    const verified = await jsonRequest(
      base,
      'POST',
      '/v1/passports/verify',
      { token: issued.data.token, action: 'read_prices' },
      { 'X-Union-Client': 'economi-gateway' },
    );
    assert.equal(verified.status, 200);
    assert.equal(verified.data.valid, true);
    assert.equal(verified.data.status, 'active');
    assert.equal(verified.data.passport_id, issued.data.passport_id);
    assert.equal(verified.data.agent_id, issued.data.agent_id);
    assert.equal(verified.data.reason, 'ok');
    assert.equal(verified.data.action_allowed, true);
    assert.ok(verified.data.mandate);
    assert.ok(verified.data.reputation_summary);
  });

  it('revokes a passport immediately so the next verify fails closed', async () => {
    const { issued } = await onboardAndIssue(base, 'revoke@example.ru');
    const revoked = await jsonRequest(base, 'POST', `/v1/passports/${issued.data.passport_id}/revoke`, {
      reason: 'owner_request',
      actor: 'account_owner',
    });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.data.status, 'revoked');

    const verified = await jsonRequest(base, 'POST', '/v1/passports/verify', {
      token: issued.data.token,
      action: 'read_prices',
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.data.valid, false);
    assert.equal(verified.data.status, 'revoked');
    assert.equal(verified.data.reason, 'passport_revoked');
    assert.equal(verified.data.action_allowed, false);
  });

  it('requires human escalation for confirm_payment even with a valid mandate', async () => {
    const { issued } = await onboardAndIssue(base, 'pay@example.ru');
    const verified = await jsonRequest(base, 'POST', '/v1/passports/verify', {
      token: issued.data.token,
      action: 'confirm_payment',
      amount: { amount: '1200.00', currency: 'RUB' },
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.data.valid, true);
    assert.equal(verified.data.status, 'active');
    assert.equal(verified.data.action_allowed, false);
    assert.equal(verified.data.escalation_required, true);
    assert.equal(verified.data.reason, 'human_escalation_required');
  });

  it('default-denies first contact without a passport and returns a verification hint', async () => {
    const verified = await jsonRequest(base, 'POST', '/v1/passports/verify', {
      action: 'read_stock',
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.data.valid, false);
    assert.equal(verified.data.reason, 'passport_missing');
    assert.equal(verified.data.decision, 'default_deny');
    assert.equal(verified.data.verification_hint, 'доступно с верификацией');
    assert.ok(verified.data.passport_issuance_url);
    assert.equal(verified.data.action_allowed, false);
  });

  it('writes an append-only hash-chain disclosure log and detects integrity', async () => {
    const { issued } = await onboardAndIssue(base, 'disclose@example.ru');

    const denied = await jsonRequest(base, 'POST', '/v1/disclosures', {
      passport_id: issued.data.passport_id,
      requester: { type: 'economi_operator', id: 'ecn_ops_1' },
      case_id: 'dispute_0',
      fields: ['email'],
    });
    assert.equal(denied.status, 400);
    assert.equal(denied.data.granted, false);
    assert.equal(denied.data.logged, true);

    const granted = await jsonRequest(base, 'POST', '/v1/disclosures', {
      passport_id: issued.data.passport_id,
      requester: { type: 'economi_operator', id: 'ecn_ops_1' },
      case_id: 'dispute_1',
      basis: 'спор по преддоговору: принципал оспаривает полномочия агента',
      fields: ['email', 'external_id_ref', 'account_id'],
    });
    assert.equal(granted.status, 200);
    assert.equal(granted.data.granted, true);
    assert.equal(granted.data.fields.email, 'disclose@example.ru');
    assert.ok(granted.data.fields.external_id_ref.subject_hash);

    const log = await jsonRequest(base, 'GET', '/v1/disclosures/log');
    assert.equal(log.status, 200);
    assert.equal(log.data.valid_chain, true);
    assert.ok(log.data.length >= 2);

    const entries = log.data.entries;
    assert.equal(entries[0].prev_hash, GENESIS_HASH);
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      const body = {
        seq: entry.seq,
        prev_hash: entry.prev_hash,
        occurred_at: entry.occurred_at,
        requester: entry.requester,
        case_id: entry.case_id,
        basis: entry.basis,
        passport_id: entry.passport_id,
        fields_requested: entry.fields_requested,
        result: entry.result,
      };
      assert.equal(entry.entry_hash, hashEntry(body));
      if (i > 0) assert.equal(entry.prev_hash, entries[i - 1].entry_hash);
    }

    const last = entries[entries.length - 1];
    assert.equal(last.case_id, 'dispute_1');
    assert.equal(last.result, 'granted');
    assert.equal(last.requester.id, 'ecn_ops_1');
    assert.ok(last.basis);
    assert.ok(last.occurred_at);
  });
});
