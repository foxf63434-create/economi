#!/usr/bin/env node
'use strict';

const { ConnectorGateway } = require('../core/gateway');
const { MoySkladApiError } = require('../adapters/moysklad');
const { loadEnv } = require('../core/env');
const mock = require('../mocks/moysklad-data');

function line(title) {
  return `\n=== ${title} ===`;
}

function print(silent, text) {
  if (!silent) process.stdout.write(`${text}\n`);
}

function failReport(silent, message, extra = {}) {
  print(silent, line('Ошибка демо'));
  print(silent, message);
  return {
    ok: false,
    scenario: 'dealer-price-escalation',
    error: extra.error || 'demo_failed',
    http_status: extra.http_status || extra.status || null,
    message,
    ...extra,
  };
}

function sourceErrorText(result) {
  if (!result) return 'неизвестная ошибка';
  if (result.message) return result.message;
  if (result.reason) return result.reason;
  return result.error || 'неизвестная ошибка';
}

/**
 * Демо: агент запросил цену → получил остаток → запросил дилерскую цену
 * → отказ default-deny → эскалация владельцу.
 */
async function runDealerPriceEscalation(options = {}) {
  loadEnv();
  const silent = Boolean(options.silent);
  const gateway =
    options.gateway ||
    new ConnectorGateway({
      memoryOnly: Boolean(options.memoryOnly),
      auditPath: options.auditPath,
      mode: options.mode,
    });
  const passport = gateway.demoPassport;
  const live = gateway.adapter.mode === 'live';
  const steps = [];

  print(silent, 'ECONOMI Phase 0 — демо эскалации дилерской цены');
  print(silent, `Режим адаптера: ${gateway.adapter.mode}`);
  print(silent, `Агент: ${passport.agent.name} (${passport.agent_id}), trust=${passport.trust.level}`);

  let productId = options.productId || process.env.PRODUCT_ID || null;
  let warehouseId = options.warehouseId || process.env.WAREHOUSE_ID || null;

  if (live) {
    print(silent, line('Каталог live: get_products({ limit: 5 })'));
    let catalog;
    try {
      catalog = await gateway.getProducts({ limit: 5 }, passport);
    } catch (err) {
      const body = err instanceof MoySkladApiError ? err.body : err.message;
      const status = err instanceof MoySkladApiError ? err.status : null;
      return failReport(silent, `Ошибка API МойСклад${status ? ` HTTP ${status}` : ''}: ${body}`, {
        error: 'moysklad_api_error',
        http_status: status,
        api_body: body,
      });
    }
    if (!catalog.ok) {
      return failReport(
        silent,
        `Ошибка API МойСклад HTTP ${catalog.http_status || catalog.status}: ${sourceErrorText(catalog)}`,
        {
          error: catalog.error,
          http_status: catalog.http_status || catalog.status,
          api_body: catalog.message || sourceErrorText(catalog),
        }
      );
    }
    if (!Array.isArray(catalog.data) || catalog.data.length === 0) {
      return failReport(silent, 'Каталог МойСклад пуст: get_products вернул 0 товаров.', {
        error: 'empty_catalog',
      });
    }
    if (!productId) {
      productId = catalog.data[0].source?.source_id || catalog.data[0].id;
    }
    print(silent, `Выбран товар: ${catalog.data[0].name?.ru || productId} (${productId})`);
  } else {
    productId = productId || mock.DEMO_PRODUCT_ID;
    warehouseId = warehouseId || mock.DEMO_WAREHOUSE_ID;
  }

  print(silent, `Товар source_id: ${productId}`);
  if (warehouseId) print(silent, `Склад source_id: ${warehouseId}`);

  print(silent, line('Шаг 1. Агент запросил розничную цену'));
  const price = await gateway.getPrice(productId, { price_type: 'retail' }, passport);
  steps.push({ step: 1, name: 'get_price_retail', result: price });
  if (!price.ok) {
    return failReport(
      silent,
      `Розничная цена недоступна HTTP ${price.http_status || price.status}: ${sourceErrorText(price)}`,
      {
        error: price.error,
        http_status: price.http_status || price.status,
        api_body: price.message || sourceErrorText(price),
        steps,
        audit: gateway.listAudit(),
      }
    );
  }
  print(
    silent,
    `Разрешено: ${price.data.amount} ${price.data.currency}, price_type=${price.data.price_type}`
  );

  print(silent, line('Шаг 2. Агент запросил остаток'));
  const stock = await gateway.getStock(productId, warehouseId, passport);
  steps.push({ step: 2, name: 'get_stock', result: stock });
  if (!stock.ok) {
    return failReport(
      silent,
      `Остаток недоступен HTTP ${stock.http_status || stock.status}: ${sourceErrorText(stock)}`,
      {
        error: stock.error,
        http_status: stock.http_status || stock.status,
        api_body: stock.message || sourceErrorText(stock),
        steps,
        audit: gateway.listAudit(),
      }
    );
  }
  print(
    silent,
    `Разрешено: available=${stock.data.available}, reserved=${stock.data.reserved}, inTransit=${stock.data.inTransit}, availability=${stock.data.availability}`
  );

  print(silent, line('Шаг 3. Агент запросил дилерскую цену'));
  const dealer = await gateway.getPrice(productId, { price_type: 'dealer' }, passport);
  steps.push({ step: 3, name: 'get_price_dealer', result: dealer });
  if (dealer.ok) {
    return failReport(silent, 'Ошибка сценария: дилерская цена не должна выдаваться агенту.', {
      steps,
      audit: gateway.listAudit(),
    });
  }
  print(silent, `Отказ default-deny: ${dealer.reason}`);

  print(silent, line('Шаг 4. Эскалация дилерской цены человеку'));
  const ticket = dealer.escalation;
  steps.push({ step: 4, name: 'escalate_to_owner', result: ticket });
  if (!ticket) {
    return failReport(silent, 'Ошибка сценария: заявка владельцу не создана.', {
      steps,
      audit: gateway.listAudit(),
    });
  }
  print(silent, `Создана заявка ${ticket.ticket_id} со статусом ${ticket.status}`);
  print(silent, ticket.message);

  const audit = gateway.listAudit();
  print(silent, line('Журнал'));
  print(silent, `Событий: ${audit.events.length}; целостность hash-chain: ${audit.verification.ok ? 'ok' : 'FAIL'}`);
  print(silent, `Последний hash: ${audit.verification.last_hash}`);
  print(silent, line('Итог'));
  print(silent, 'Розничная цена и остаток выданы. Дилерская цена скрыта и эскалирована владельцу.');

  const ok =
    price.ok &&
    stock.ok &&
    !dealer.ok &&
    dealer.status === 403 &&
    Boolean(ticket) &&
    audit.verification.ok;

  return {
    ok,
    scenario: 'dealer-price-escalation',
    mode: gateway.adapter.mode,
    product_id: productId,
    warehouse_id: warehouseId,
    retail_price: price.data,
    stock: stock.data,
    dealer_denied: {
      reason: dealer.reason,
      status: dealer.status,
    },
    escalation: ticket,
    audit: {
      events: audit.events.length,
      verification: audit.verification,
    },
    steps: steps.map((item) => ({ step: item.step, name: item.name })),
  };
}

async function main() {
  const report = await runDealerPriceEscalation();
  if (!report.ok) {
    process.stderr.write(`${report.message || 'Демо завершилось с ошибкой.'}\n`);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch((err) => {
    const text = err instanceof MoySkladApiError ? err.body : err.stack || err.message;
    process.stderr.write(`${text}\n`);
    process.exitCode = 1;
  });
}

module.exports = { runDealerPriceEscalation };
