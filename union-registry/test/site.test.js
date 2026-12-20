'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('../src/server');

async function jsonRequest(base, method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

describe('union-registry site', () => {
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

  it('GET / returns the thin-slice HTML wizard and revoke controls', async () => {
    const res = await fetch(`${base}/`);
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/html/);
    assert.match(html, /Союз ИИ/);
    assert.match(html, /Союз искусственного интеллекта и цифровых технологий/);
    assert.match(html, /id="wizard"/);
    assert.match(html, /id="step-email"/);
    assert.match(html, /id="confirm-owner"/);
    assert.match(html, /Я подтверждаю, что являюсь владельцем агента/);
    assert.match(html, /id="step-provider"/);
    assert.match(html, /id="step-mandate"/);
    assert.match(html, /id="revoke-passport"/);
    assert.match(html, /Отозвать паспорт/);
    assert.match(html, /id="verify-form"/);
    assert.match(html, /href="\/styles.css"/);
    assert.match(html, /src="\/app.js"/);
  });

  it('GET /styles.css and GET /app.js return static assets', async () => {
    const css = await fetch(`${base}/styles.css`);
    const js = await fetch(`${base}/app.js`);
    assert.equal(css.status, 200);
    assert.equal(js.status, 200);
    assert.match(css.headers.get('content-type') || '', /text\/css/);
    assert.match(js.headers.get('content-type') || '', /(text|application)\/javascript/);
    const cssText = await css.text();
    const jsText = await js.text();
    assert.match(cssText, /--accent/);
    assert.match(jsText, /\/v1\/onboarding\/email\/start/);
    assert.match(jsText, /\/v1\/passports\/verify/);
    assert.match(jsText, /agent_ownership_confirmed/);
  });

  it('keeps JSON API endpoints available next to the site', async () => {
    const health = await jsonRequest(base, 'GET', '/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);

    const start = await jsonRequest(base, 'POST', '/v1/onboarding/email/start', {
      email: 'site-slice@example.ru',
    });
    assert.equal(start.status, 200);
    assert.ok(start.data.confirm_token);
    assert.ok(start.data.session_id);

    const confirm = await jsonRequest(base, 'POST', '/v1/onboarding/email/confirm', {
      token: start.data.confirm_token,
      consent: 'agent_ownership_confirmed',
    });
    assert.equal(confirm.status, 200);

    const bind = await jsonRequest(base, 'POST', '/v1/onboarding/external-id/callback', {
      session_id: start.data.session_id,
      provider: 'oidc',
      subject: 'intl-sub-1',
      state: 'site-test',
    });
    assert.equal(bind.status, 200);

    const issued = await jsonRequest(base, 'POST', '/v1/passports', {
      session_id: start.data.session_id,
      agent: { label: 'Переговорщик' },
      mandate: { operations: ['read_prices', 'negotiate', 'request_return'] },
    });
    assert.equal(issued.status, 201);
    assert.equal(issued.data.status, 'active');

    const verified = await jsonRequest(base, 'POST', '/v1/passports/verify', {
      token: issued.data.token,
      action: 'negotiate',
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.data.valid, true);
    assert.equal(verified.data.action_allowed, true);

    const publicCard = await jsonRequest(base, 'GET', `/v1/registry/agents/${issued.data.agent_id}`);
    assert.equal(publicCard.status, 200);
    assert.equal(publicCard.data.agent_id, issued.data.agent_id);
    assert.equal(publicCard.data.status, 'active');
    assert.ok(publicCard.data.issued_at);
    assert.equal(publicCard.data.email, undefined);
    assert.equal(publicCard.data.account_id, undefined);
    assert.equal(publicCard.data.mandate, undefined);

    const revoked = await jsonRequest(
      base,
      'POST',
      `/v1/passports/${issued.data.passport_id}/revoke`,
      { reason: 'owner_request', actor: 'account_owner' },
    );
    assert.equal(revoked.status, 200);
    assert.equal(revoked.data.status, 'revoked');

    const afterRevoke = await jsonRequest(base, 'GET', `/v1/registry/agents/${issued.data.agent_id}`);
    assert.equal(afterRevoke.status, 200);
    assert.equal(afterRevoke.data.status, 'revoked');

    const missing = await jsonRequest(base, 'POST', '/v1/passports/verify', {
      action: 'read_stock',
    });
    assert.equal(missing.status, 200);
    assert.equal(missing.data.decision, 'default_deny');
    assert.equal(missing.data.verification_hint, 'доступно с верификацией');
  });
});
