'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parseYaml } = require('../src/core/yaml');
const { loadPolicy, evaluatePolicy } = require('../src/core/policy');
const { loadDemoPassport, validatePassport } = require('../src/core/passport');
const { AuditLog } = require('../src/core/audit-log');
const { MoySkladAdapter } = require('../src/adapters/moysklad');
const { ConnectorGateway } = require('../src/core/gateway');
const { runDealerPriceEscalation } = require('../src/demo/dealer-price-escalation');
const mock = require('../src/mocks/moysklad-data');

describe('policy.yaml', () => {
  it('parses default-deny warehouse policy', () => {
    const policy = loadPolicy();
    assert.equal(policy.default, 'deny');
    assert.equal(policy.template, 'warehouse-retail-v1');
    assert.deepEqual(policy.rules[0].price_types_allowed, ['retail']);
    assert.ok(policy.hidden_always.includes('Price.dealer'));
  });

  it('parses a tiny yaml sample', () => {
    const parsed = parseYaml('default: deny\nrules:\n  - agent_trust: verified\n    operations:\n      - get_price\n');
    assert.equal(parsed.default, 'deny');
    assert.equal(parsed.rules[0].agent_trust, 'verified');
    assert.deepEqual(parsed.rules[0].operations, ['get_price']);
  });
});

describe('passport', () => {
  it('accepts the demo passport', () => {
    const check = validatePassport(loadDemoPassport());
    assert.equal(check.ok, true);
    assert.equal(check.trust, 'verified');
  });
});

describe('moysklad mock adapter', () => {
  it('returns canonical products, retail price and stock', async () => {
    const adapter = new MoySkladAdapter();
    const products = await adapter.get_products({ sku: 'BOSCH-GBH226' });
    assert.equal(products.length, 1);
    assert.equal(products[0].unit, '796');
    assert.equal(products[0].source.system, 'moysklad');

    const price = await adapter.get_price(mock.DEMO_PRODUCT_ID, { price_type: 'retail' });
    assert.equal(price.amount, '12990.00');
    assert.equal(price.currency, 'RUB');
    assert.equal(price.price_type, 'retail');

    const dealer = await adapter.get_price(mock.DEMO_PRODUCT_ID, { price_type: 'dealer' });
    assert.equal(dealer.price_type, 'dealer');
    assert.equal(dealer.amount, '10490.00');

    const stock = await adapter.get_stock(mock.DEMO_PRODUCT_ID, mock.DEMO_WAREHOUSE_ID);
    assert.equal(stock.available, '12');
    assert.equal(stock.unit, '796');
  });

  it('refuses live mode', () => {
    assert.throws(() => new MoySkladAdapter({ mode: 'live' }), /не реализован/);
  });
});

describe('default-deny', () => {
  it('allows retail and denies dealer with escalation', () => {
    const policy = loadPolicy();
    const allow = evaluatePolicy(policy, {
      trust: 'verified',
      operation: 'get_price',
      price_type: 'retail',
    });
    assert.equal(allow.decision, 'allow');

    const deny = evaluatePolicy(policy, {
      trust: 'verified',
      operation: 'get_price',
      price_type: 'dealer',
    });
    assert.equal(deny.decision, 'deny');
    assert.equal(deny.escalate, true);
  });
});

describe('audit hash-chain', () => {
  it('verifies appended events', () => {
    const log = new AuditLog({ memoryOnly: true });
    log.append({ type: 'agent.request', payload: { n: 1 } });
    log.append({ type: 'policy.decision', payload: { n: 2 } });
    const result = log.verify();
    assert.equal(result.ok, true);
    assert.equal(result.entries, 2);
  });
});

describe('demo scenario', () => {
  it('escalates dealer price and keeps the journal intact', async () => {
    const gateway = new ConnectorGateway({ memoryOnly: true });
    const report = await runDealerPriceEscalation({ gateway, silent: true });
    assert.equal(report.ok, true);
    assert.equal(report.dealer_denied.status, 403);
    assert.equal(report.escalation.status, 'pending_owner');
    assert.equal(report.audit.verification.ok, true);
  });
});

describe('required files', () => {
  it('keeps stand sources in place', () => {
    const root = path.join(__dirname, '..');
    for (const rel of [
      'README.md',
      'package.json',
      'Dockerfile',
      'docker-compose.yml',
      'config/policy.yaml',
      'src/server.js',
    ]) {
      assert.equal(fs.existsSync(path.join(root, rel)), true, rel);
    }
  });
});
