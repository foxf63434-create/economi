#!/usr/bin/env node
'use strict';

const { ConnectorGateway } = require('../core/gateway');
const mock = require('../mocks/moysklad-data');

function line(title) {
  return `\n=== ${title} ===`;
}

function print(silent, text) {
  if (!silent) process.stdout.write(`${text}\n`);
}

/**
 * Демо: агент запросил цену → получил остаток → запросил дилерскую цену
 * → отказ default-deny → эскалация владельцу.
 */
async function runDealerPriceEscalation(options = {}) {
  const silent = Boolean(options.silent);
  const gateway =
    options.gateway ||
    new ConnectorGateway({
      memoryOnly: Boolean(options.memoryOnly),
      auditPath: options.auditPath,
    });
  const passport = gateway.demoPassport;
  const productId = mock.DEMO_PRODUCT_ID;
  const warehouseId = mock.DEMO_WAREHOUSE_ID;
  const steps = [];

  print(silent, 'ECONOMI Phase 0 — демо эскалации дилерской цены');
  print(silent, `Агент: ${passport.agent.name} (${passport.agent_id}), trust=${passport.trust.level}`);
  print(silent, `Товар source_id: ${productId}`);
  print(silent, `Склад source_id: ${warehouseId}`);

  print(silent, line('Шаг 1. Агент запросил розничную цену'));
  const price = await gateway.getPrice(productId, { price_type: 'retail' }, passport);
  steps.push({ step: 1, name: 'get_price_retail', result: price });
  if (!price.ok) {
    print(silent, `Ошибка: розничная цена недоступна (${price.reason || price.error})`);
    return { ok: false, steps, audit: gateway.listAudit() };
  }
  print(
    silent,
    `Разрешено: ${price.data.amount} ${price.data.currency}, price_type=${price.data.price_type}`
  );

  print(silent, line('Шаг 2. Агент запросил остаток'));
  const stock = await gateway.getStock(productId, warehouseId, passport);
  steps.push({ step: 2, name: 'get_stock', result: stock });
  if (!stock.ok) {
    print(silent, `Ошибка: остаток недоступен (${stock.reason || stock.error})`);
    return { ok: false, steps, audit: gateway.listAudit() };
  }
  print(
    silent,
    `Разрешено: available=${stock.data.available}, reserved=${stock.data.reserved}, availability=${stock.data.availability}`
  );

  print(silent, line('Шаг 3. Агент запросил дилерскую цену'));
  const dealer = await gateway.getPrice(productId, { price_type: 'dealer' }, passport);
  steps.push({ step: 3, name: 'get_price_dealer', result: dealer });
  if (dealer.ok) {
    print(silent, 'Ошибка сценария: дилерская цена не должна выдаваться агенту.');
    return { ok: false, steps, audit: gateway.listAudit() };
  }
  print(silent, `Отказ default-deny: ${dealer.reason}`);

  print(silent, line('Шаг 4. Эскалация дилерской цены человеку'));
  const ticket = dealer.escalation;
  steps.push({ step: 4, name: 'escalate_to_owner', result: ticket });
  if (!ticket) {
    print(silent, 'Ошибка сценария: заявка владельцу не создана.');
    return { ok: false, steps, audit: gateway.listAudit() };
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
    process.stderr.write('Демо завершилось с ошибкой.\n');
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`${err.stack || err.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { runDealerPriceEscalation };
