'use strict';

process.env.MOYSKLAD_MODE = process.env.MOYSKLAD_MODE || 'mock';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { parseYaml } = require('../src/core/yaml');
const { loadPolicy, evaluatePolicy } = require('../src/core/policy');
const { loadDemoPassport, validatePassport } = require('../src/core/passport');
const { AuditLog } = require('../src/core/audit-log');
const { MoySkladAdapter, MoySkladApiError } = require('../src/adapters/moysklad');
const { ConnectorGateway } = require('../src/core/gateway');
const { runDealerPriceEscalation } = require('../src/demo/dealer-price-escalation');
const { loadEnv, parseEnvFile, resolveMoySkladMode } = require('../src/core/env');
const mock = require('../src/mocks/moysklad-data');

const LIVE_TOKEN = 'test-token-must-not-leak-9f3a';
const LIVE_PRODUCT_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee1';

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve(`http://127.0.0.1:${port}/api/remap/1.2`);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

function createMockMoySkladServer(options = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      requests.push({
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization,
        accept: req.headers.accept,
      });

      if (options.forceStatus) {
        res.writeHead(options.forceStatus, { 'Content-Type': 'application/json;charset=utf-8' });
        res.end(options.forceBody || `{"errors":[{"error":"forced ${options.forceStatus}"}]}`);
        return;
      }

      if (req.headers.authorization !== `Bearer ${LIVE_TOKEN}`) {
        res.writeHead(401, { 'Content-Type': 'application/json;charset=utf-8' });
        res.end('{"errors":[{"error":"Неверный токен авторизации","code":1056}]}');
        return;
      }

      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method !== 'GET') {
        res.writeHead(405, { 'Content-Type': 'application/json;charset=utf-8' });
        res.end('{"errors":[{"error":"method not allowed"}]}');
        return;
      }

      if (url.pathname.endsWith('/entity/product') && !url.pathname.includes(LIVE_PRODUCT_ID)) {
        res.writeHead(200, { 'Content-Type': 'application/json;charset=utf-8' });
        res.end(
          JSON.stringify({
            rows: [
              {
                id: LIVE_PRODUCT_ID,
                name: 'Живой товар стенда',
                article: 'LIVE-001',
                code: 'L001',
                uom: { name: 'шт' },
                vat: 20,
                vatEnabled: true,
                salePrices: [
                  {
                    value: 250050,
                    currency: { isoCode: 'RUB' },
                    priceType: { name: 'Цена продажи', externalCode: 'retail' },
                  },
                  {
                    value: 199000,
                    currency: { isoCode: 'RUB' },
                    priceType: { name: 'Дилерская', externalCode: 'dealer' },
                  },
                ],
              },
            ],
          })
        );
        return;
      }

      if (url.pathname.endsWith(`/entity/product/${LIVE_PRODUCT_ID}`)) {
        res.writeHead(200, { 'Content-Type': 'application/json;charset=utf-8' });
        res.end(
          JSON.stringify({
            id: LIVE_PRODUCT_ID,
            name: 'Живой товар стенда',
            article: 'LIVE-001',
            uom: { name: 'шт' },
            vat: 20,
            vatEnabled: true,
            salePrices: [
              {
                value: 250050,
                currency: { isoCode: 'RUB' },
                priceType: { name: 'Цена продажи', externalCode: 'retail' },
              },
              {
                value: 199000,
                currency: { isoCode: 'RUB' },
                priceType: { name: 'Дилерская', externalCode: 'dealer' },
              },
            ],
          })
        );
        return;
      }

      if (url.pathname.endsWith('/report/stock/all') || url.pathname.endsWith('/report/stock/bystore')) {
        res.writeHead(200, { 'Content-Type': 'application/json;charset=utf-8' });
        res.end(
          JSON.stringify({
            rows: [
              {
                meta: { href: `https://api.moysklad.ru/api/remap/1.2/entity/product/${LIVE_PRODUCT_ID}` },
                stock: 9,
                reserve: 2,
                inTransit: 3,
                quantity: 7,
                stockByStore: [
                  {
                    storeId: 'store-1',
                    meta: { href: 'https://api.moysklad.ru/api/remap/1.2/entity/store/store-1' },
                    stock: 9,
                    reserve: 2,
                    inTransit: 3,
                    quantity: 7,
                  },
                ],
              },
            ],
          })
        );
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json;charset=utf-8' });
      res.end('{"errors":[{"error":"Объект не найден","code":1021}]}');
    });
  });

  return { server, requests };
}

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

describe('env loader', () => {
  it('does not overwrite already set process.env', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'economi-env-'));
    fs.writeFileSync(path.join(dir, '.env.local'), 'STAND_ENV_PROBE=from-file\nMOYSKLAD_TOKEN=file-token\n');
    process.env.STAND_ENV_PROBE = 'already-set';
    const previousToken = process.env.MOYSKLAD_TOKEN;
    delete process.env.MOYSKLAD_TOKEN;
    loadEnv({ root: dir });
    assert.equal(process.env.STAND_ENV_PROBE, 'already-set');
    assert.equal(process.env.MOYSKLAD_TOKEN, 'file-token');
    if (previousToken === undefined) delete process.env.MOYSKLAD_TOKEN;
    else process.env.MOYSKLAD_TOKEN = previousToken;
    delete process.env.STAND_ENV_PROBE;
  });

  it('defaults to live only when token is present', () => {
    const parsed = parseEnvFile('MOYSKLAD_MODE=mock\n# comment\nFOO="bar"\n');
    assert.equal(parsed.MOYSKLAD_MODE, 'mock');
    assert.equal(parsed.FOO, 'bar');
    assert.equal(resolveMoySkladMode('mock'), 'mock');
    assert.equal(resolveMoySkladMode('live'), 'live');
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
    const adapter = new MoySkladAdapter({ mode: 'mock' });
    const products = await adapter.get_products({ sku: 'BOSCH-GBH226' });
    assert.equal(products.length, 1);
    assert.equal(products[0].unit, '796');
    assert.equal(products[0].source.system, 'moysklad');

    const price = await adapter.get_price(mock.DEMO_PRODUCT_ID, { price_type: 'retail' });
    assert.equal(price.amount, '12990.00');
    assert.equal(price.currency, 'RUB');
    assert.equal(price.price_type, 'retail');

    const dealer = await adapter.get_price(mock.DEMO_PRODUCT_ID, { priceType: 'dealer' });
    assert.equal(dealer.price_type, 'dealer');
    assert.equal(dealer.amount, '10490.00');

    const stock = await adapter.get_stock(mock.DEMO_PRODUCT_ID, mock.DEMO_WAREHOUSE_ID);
    assert.equal(stock.available, '12');
    assert.equal(stock.reserve, '2');
    assert.equal(stock.inTransit, '4');
    assert.equal(stock.unit, '796');
  });

  it('closes mutations with the safety gate', async () => {
    const adapter = new MoySkladAdapter({ mode: 'mock' });
    await assert.rejects(() => adapter.mutate('POST'), /Safety-гейт/);
  });
});

describe('moysklad live HTTP client', () => {
  let mockApi;
  let apiBase;

  before(async () => {
    mockApi = createMockMoySkladServer();
    apiBase = await listen(mockApi.server);
  });

  after(async () => {
    await closeServer(mockApi.server);
  });

  it('reads products, retail price and stock from JSON API 1.2', async () => {
    const adapter = new MoySkladAdapter({
      mode: 'live',
      token: LIVE_TOKEN,
      apiBase,
    });
    const products = await adapter.get_products({ limit: 5, search: 'Живой' });
    assert.equal(products.length, 1);
    assert.equal(products[0].sku, 'LIVE-001');
    assert.equal(products[0].unit, '796');
    assert.equal(products[0].source.source_id, LIVE_PRODUCT_ID);

    const price = await adapter.get_price(LIVE_PRODUCT_ID, { priceType: 'retail' });
    assert.equal(price.amount, '2500.50');
    assert.equal(price.currency, 'RUB');

    const stock = await adapter.get_stock(LIVE_PRODUCT_ID);
    assert.equal(stock.quantity, '9');
    assert.equal(stock.reserve, '2');
    assert.equal(stock.inTransit, '3');
    assert.equal(stock.available, '7');

    const productReq = mockApi.requests.find((item) => item.url.includes('/entity/product?'));
    assert.ok(productReq.url.includes('limit=5'));
    assert.ok(productReq.url.includes('expand=uom'));
    assert.equal(productReq.authorization, `Bearer ${LIVE_TOKEN}`);
    assert.equal(productReq.accept, 'application/json;charset=utf-8');
  });

  it('returns verbatim API errors and does not leak the token', async () => {
    const errorServer = createMockMoySkladServer({
      forceStatus: 401,
      forceBody: '{"errors":[{"error":"Ошибка аутентификации: token invalid","code":1056}]}',
    });
    const errorBase = await listen(errorServer.server);
    const logs = [];
    const originalError = console.error;
    const originalLog = console.log;
    console.error = (...args) => logs.push(args.join(' '));
    console.log = (...args) => logs.push(args.join(' '));

    try {
      const adapter = new MoySkladAdapter({
        mode: 'live',
        token: LIVE_TOKEN,
        apiBase: errorBase,
      });
      await assert.rejects(
        () => adapter.get_products({ limit: 1 }),
        (err) => {
          assert.equal(err instanceof MoySkladApiError, true);
          assert.equal(err.status, 401);
          assert.equal(err.body, '{"errors":[{"error":"Ошибка аутентификации: token invalid","code":1056}]}');
          assert.equal(String(err.message).includes(LIVE_TOKEN), false);
          assert.equal(String(err.body).includes(LIVE_TOKEN), false);
          return true;
        }
      );
      assert.equal(logs.join('\n').includes(LIVE_TOKEN), false);
    } finally {
      console.error = originalError;
      console.log = originalLog;
      await closeServer(errorServer.server);
    }
  });

  it('propagates 429 and 5xx with the original status', async () => {
    for (const status of [403, 404, 429, 503]) {
      const errorServer = createMockMoySkladServer({
        forceStatus: status,
        forceBody: `verbatim-body-${status}`,
      });
      const errorBase = await listen(errorServer.server);
      try {
        const adapter = new MoySkladAdapter({
          mode: 'live',
          token: LIVE_TOKEN,
          apiBase: errorBase,
        });
        await assert.rejects(
          () => adapter.get_stock(LIVE_PRODUCT_ID),
          (err) => {
            assert.equal(err.status, status);
            assert.equal(err.body, `verbatim-body-${status}`);
            return true;
          }
        );
      } finally {
        await closeServer(errorServer.server);
      }
    }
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
    const gateway = new ConnectorGateway({
      memoryOnly: true,
      adapter: new MoySkladAdapter({ mode: 'mock' }),
    });
    const report = await runDealerPriceEscalation({ gateway, silent: true });
    assert.equal(report.ok, true);
    assert.equal(report.dealer_denied.status, 403);
    assert.equal(report.escalation.status, 'pending_owner');
    assert.equal(report.audit.verification.ok, true);
  });

  it('runs the live demo against a local JSON API 1.2 mock', async () => {
    const mockApi = createMockMoySkladServer();
    const apiBase = await listen(mockApi.server);
    try {
      const gateway = new ConnectorGateway({
        memoryOnly: true,
        adapter: new MoySkladAdapter({
          mode: 'live',
          token: LIVE_TOKEN,
          apiBase,
        }),
      });
      const report = await runDealerPriceEscalation({ gateway, silent: true });
      assert.equal(report.ok, true);
      assert.equal(report.mode, 'live');
      assert.equal(report.retail_price.amount, '2500.50');
      assert.equal(report.escalation.status, 'pending_owner');
    } finally {
      await closeServer(mockApi.server);
    }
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
      '.env.example',
      'src/core/env.js',
    ]) {
      assert.equal(fs.existsSync(path.join(root, rel)), true, rel);
    }
    const gitignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
    assert.match(gitignore, /\.env\.local/);
    assert.match(gitignore, /^\.env$/m);
  });
});
