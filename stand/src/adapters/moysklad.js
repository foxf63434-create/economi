'use strict';

const mock = require('../mocks/moysklad-data');
const { normalizeUnit } = require('../core/units');

const SCHEMA_VERSION = '0.1';
const CONNECTOR_ID_DEFAULT = 'cn_stand_moysklad_demo';

/**
 * Адаптер МойСклад JSON API 1.2.
 *
 * На стенде Phase 0 реализованы только интерфейс и мок-данные.
 * Реальный HTTP-клиент к https://api.moysklad.ru/api/remap/1.2 не подключён.
 *
 * Будущие вызовы источника:
 * - get_products  → GET /entity/product
 * - get_price     → GET /entity/product/{id}  (поле salePrices)
 * - get_stock     → GET /report/stock/bystore
 */
class MoySkladAdapter {
  constructor(options = {}) {
    this.mode = options.mode || 'mock';
    this.connectorId = options.connectorId || CONNECTOR_ID_DEFAULT;
    this.data = options.data || mock;
    if (this.mode !== 'mock') {
      throw new Error(
        'Режим live для МойСклад JSON API 1.2 на этом стенде не реализован. Используйте mode=mock.'
      );
    }
  }

  /**
   * @param {object} [filter]
   * @param {string} [filter.search]
   * @param {string} [filter.sku]
   * @param {string} [filter.id]
   * @returns {Promise<object[]>} канонические Product
   */
  async get_products(filter = {}) {
    this.#assertMock();
    const search = String(filter.search || '')
      .trim()
      .toLowerCase();
    const sku = String(filter.sku || '')
      .trim()
      .toLowerCase();
    const id = String(filter.id || '').trim();

    return this.data.PRODUCTS.filter((product) => {
      if (id && product.id !== id && this.#economiProductId(product.id) !== id) {
        return false;
      }
      if (sku && String(product.article || product.code || '').toLowerCase() !== sku) {
        return false;
      }
      if (search) {
        const hay = `${product.name} ${product.article} ${product.code} ${product.pathName}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    }).map((product) => this.#toProduct(product));
  }

  /**
   * @param {string} productId ECONOMI id (`prd_...`) или source_id МойСклад
   * @param {object} [options]
   * @param {'retail'|'dealer'|'purchase'|'wholesale'|'promo'} [options.price_type='retail']
   * @returns {Promise<object|null>} канонический Price
   */
  async get_price(productId, options = {}) {
    this.#assertMock();
    const product = this.#findProduct(productId);
    if (!product) return null;

    const requestedType = options.price_type || options.priceType || 'retail';
    const salePrice = (product.salePrices || []).find(
      (item) => this.#mapPriceType(item.priceType) === requestedType
    );
    if (!salePrice) return null;

    return this.#toPrice(product, salePrice, requestedType);
  }

  /**
   * @param {string} productId
   * @param {string} [warehouseId] ECONOMI `wh_...` или source_id склада; без склада — сумма по складам
   * @returns {Promise<object|null>} канонический Stock
   */
  async get_stock(productId, warehouseId) {
    this.#assertMock();
    const product = this.#findProduct(productId);
    if (!product) return null;

    const rows = this.data.STOCK.filter((row) => row.productId === product.id);
    if (warehouseId) {
      const warehouse = this.#findWarehouse(warehouseId);
      if (!warehouse) return null;
      const row = rows.find((item) => item.warehouseId === warehouse.id);
      if (!row) {
        return this.#toStock(product, warehouse.id, { stock: 0, reserve: 0, inTransit: 0 });
      }
      return this.#toStock(product, warehouse.id, row);
    }

    const totals = rows.reduce(
      (acc, row) => ({
        stock: acc.stock + Number(row.stock || 0),
        reserve: acc.reserve + Number(row.reserve || 0),
        inTransit: acc.inTransit + Number(row.inTransit || 0),
      }),
      { stock: 0, reserve: 0, inTransit: 0 }
    );
    return this.#toStock(product, 'wh_all', totals);
  }

  listWarehouses() {
    return this.data.WAREHOUSES.map((store) => ({
      id: this.#economiWarehouseId(store.id),
      name: store.name,
      source_id: store.id,
    }));
  }

  #assertMock() {
    if (this.mode !== 'mock') {
      throw new Error('Адаптер стенда работает только на мок-данных.');
    }
  }

  #findProduct(productId) {
    const raw = String(productId || '').trim();
    return this.data.PRODUCTS.find(
      (product) => product.id === raw || this.#economiProductId(product.id) === raw
    );
  }

  #findWarehouse(warehouseId) {
    const raw = String(warehouseId || '').trim();
    return this.data.WAREHOUSES.find(
      (store) => store.id === raw || this.#economiWarehouseId(store.id) === raw
    );
  }

  #economiProductId(sourceId) {
    return `prd_${String(sourceId).replace(/-/g, '').slice(0, 16)}`;
  }

  #economiWarehouseId(sourceId) {
    return `wh_${String(sourceId).replace(/-/g, '').slice(0, 16)}`;
  }

  #mapPriceType(priceType) {
    const external = String(priceType?.externalCode || '').toLowerCase();
    if (external) return external;
    const name = String(priceType?.name || '').toLowerCase();
    if (name.includes('дилер')) return 'dealer';
    if (name.includes('закуп')) return 'purchase';
    if (name.includes('опт')) return 'wholesale';
    if (name.includes('акци') || name.includes('promo')) return 'promo';
    return 'retail';
  }

  #moneyFromMinor(value) {
    const minor = Number(value || 0);
    return (minor / 100).toFixed(2);
  }

  #qty(value) {
    const num = Number(value || 0);
    return Number.isInteger(num) ? String(num) : String(num);
  }

  #availability(available, inTransit) {
    const qty = Number(available);
    if (qty <= 0 && Number(inTransit) > 0) return 'on_order';
    if (qty <= 0) return 'out_of_stock';
    if (qty < 5) return 'low';
    return 'in_stock';
  }

  #source(entityId) {
    return {
      system: 'moysklad',
      source_id: entityId,
      connector_id: this.connectorId,
      fetched_at: new Date().toISOString(),
    };
  }

  #toProduct(product) {
    const unitInfo = normalizeUnit(product.uom?.name);
    return {
      id: this.#economiProductId(product.id),
      sku: product.article || product.code || '',
      name: { ru: product.name },
      description: { ru: product.description || '' },
      category: product.pathName || '',
      brand: product.attributes?.brand || '',
      unit: unitInfo.unit,
      raw_unit: unitInfo.unmapped ? unitInfo.raw_unit : undefined,
      unmapped: unitInfo.unmapped || undefined,
      pack: { qty: 1, unit: unitInfo.unit },
      attributes: { ...(product.attributes || {}) },
      source: this.#source(product.id),
      version: SCHEMA_VERSION,
      lang: 'ru',
    };
  }

  #toPrice(product, salePrice, priceType) {
    return {
      product_id: this.#economiProductId(product.id),
      service_id: null,
      amount: this.#moneyFromMinor(salePrice.value),
      currency: salePrice.currency?.isoCode || 'RUB',
      vat_included: Boolean(product.vatEnabled),
      vat_rate: String(product.vat ?? ''),
      price_type: priceType,
      min_qty: 1,
      valid_from: null,
      valid_to: null,
      visibility: 'policy',
      version: SCHEMA_VERSION,
    };
  }

  #toStock(product, warehouseSourceId, row) {
    const unitInfo = normalizeUnit(product.uom?.name);
    const quantity = Number(row.stock || 0);
    const reserved = Number(row.reserve || 0);
    const available = Math.max(quantity - reserved, 0);
    const locationId =
      warehouseSourceId === 'wh_all' ? 'wh_all' : this.#economiWarehouseId(warehouseSourceId);
    return {
      product_id: this.#economiProductId(product.id),
      location_id: locationId,
      quantity: this.#qty(quantity),
      reserved: this.#qty(reserved),
      available: this.#qty(available),
      unit: unitInfo.unit,
      availability: this.#availability(available, row.inTransit),
      as_of: new Date().toISOString(),
      version: SCHEMA_VERSION,
    };
  }
}

module.exports = { MoySkladAdapter, SCHEMA_VERSION };
