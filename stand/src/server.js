'use strict';

const http = require('http');
const { URL } = require('url');
const { ConnectorGateway } = require('./core/gateway');
const { runDealerPriceEscalation } = require('./demo/dealer-price-escalation');
const { loadEnv } = require('./core/env');

loadEnv();

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

function sendJson(res, status, body) {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readPassport(req) {
  return req.headers['x-economi-passport'] || req.headers['x-agent-passport'] || null;
}

function createServer(gateway = new ConnectorGateway()) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const passport = readPassport(req);

      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, {
          status: 'ok',
          service: 'economi-stand',
          phase: '0',
          adapter: gateway.adapter.mode === 'live' ? 'moysklad-live' : 'moysklad-mock',
          mode: gateway.adapter.mode,
          policy: gateway.policy.default,
          time: new Date().toISOString(),
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/products') {
        const result = await gateway.getProducts(
          {
            search: url.searchParams.get('search') || undefined,
            sku: url.searchParams.get('sku') || undefined,
            id: url.searchParams.get('id') || undefined,
            limit: url.searchParams.get('limit') || undefined,
            offset: url.searchParams.get('offset') || undefined,
          },
          passport
        );
        sendJson(res, result.status, result);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/price') {
        const productId = url.searchParams.get('productId') || url.searchParams.get('product_id');
        if (!productId) {
          sendJson(res, 400, { ok: false, error: 'productId_required' });
          return;
        }
        const result = await gateway.getPrice(
          productId,
          { price_type: url.searchParams.get('price_type') || 'retail' },
          passport
        );
        sendJson(res, result.status, result);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/stock') {
        const productId = url.searchParams.get('productId') || url.searchParams.get('product_id');
        if (!productId) {
          sendJson(res, 400, { ok: false, error: 'productId_required' });
          return;
        }
        const result = await gateway.getStock(
          productId,
          url.searchParams.get('warehouseId') || url.searchParams.get('warehouse_id') || undefined,
          passport
        );
        sendJson(res, result.status, result);
        return;
      }

      if ((req.method === 'GET' || req.method === 'POST') && url.pathname === '/api/demo/run') {
        const report = await runDealerPriceEscalation({
          gateway,
          silent: true,
        });
        sendJson(res, report.ok ? 200 : 500, report);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/audit') {
        sendJson(res, 200, gateway.listAudit());
        return;
      }

      sendJson(res, 404, { ok: false, error: 'not_found', path: url.pathname });
    } catch (err) {
      sendJson(res, err.status || 500, {
        ok: false,
        error: err.name === 'MoySkladApiError' ? 'moysklad_api_error' : 'internal_error',
        http_status: err.status || 500,
        message: err.body || err.message,
      });
    }
  });

  server.gateway = gateway;
  return server;
}

function start() {
  const gateway = new ConnectorGateway();
  const server = createServer(gateway);
  server.listen(PORT, HOST, () => {
    process.stdout.write(
      `ECONOMI stand listening on http://${HOST}:${PORT} (${gateway.adapter.mode} MoySklad, default-deny)\n`
    );
  });
  return server;
}

if (require.main === module) {
  start();
}

module.exports = { createServer, start };
