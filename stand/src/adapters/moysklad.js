'use strict';

const mock = require('../mocks/moysklad-data');
const { normalizeUnit } = require('../core/units');
const { loadEnv, getMoySkladConfig } = require('../core/env');

const SCHEMA_VERSION = '0.1';
const CONNECTOR_ID_DEFAULT = 'cn_stand_moysklad_demo';
const DEFAULT_LIMIT = 100;

class MoySkladApiError extends Error {
  constructor({ status, body, method, path }) {
    const verbatim = body == null ? '' : String(body);
    super(`MoySklad API ${status}: ${verbatim}`);
    this.name = 'MoySkladApiError';
    this.status = status;
    this.body = verbatim;
    this.method = method;
    this.path = path;
  }
}

class MoySkladSafetyError extends Error {
  constructor(method) {
    super(`Safety-гейт: мутация ${method} к МойСклад закрыта. Разрешены только операции чтения GET.`);
    this.name = 'MoySkladSafetyError';
    this.status = 405;
    this.method = method;
  }
}

function redactSecret(text, token) {
  const raw = text == null ? '' : String(text);
  if (!token) return raw;
  return raw.split(token).join('[redacted]');
}

/**
 * Адаптер МойСклад JSON API 1.2.
 *
 * mode=mock — оффлайн-данные.
 * mode=live — только GET к JSON API 1.2. Мутации закрыты safety-гейтом.
 */
class MoySkladAdapter {
  constructor(options = {}) {
    loadEnv();
    const config = getMoySkladConfig(options);
    this.mode = options.mode || config.mode;
    this.connectorId = options.connectorId || CONNECTOR_ID_DEFAULT;
    this.data = options.data || mock;
    this.token = options.token != null ? options.token : config.token;
    this.apiBase = (options.apiBase || config.apiBase).replace(/\/$/, '');
    this.retailPriceType = options.retailPriceType || config.retailPriceType;
    this.dealerPriceType = options.dealerPriceType || config.dealerPriceType;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.productCache = new Map();

    if (this.mode !== 'mock' && this.mode !== 'live') {
      throw new Error(`Неизвестный режим адаптера МойСклад: ${this.mode}`);
    }
    if (this.mode === 'live' && !this.token) {
      throw new Error('Для режима live нужен MOYSKLAD_TOKEN. Токен в репозиторий не записывается.');
    }
    if (this.mode === 'live' && typeof this.fetchImpl !== 'function') {
      throw new Error('Для режима live нужен нативный fetch (Node.js ≥ 20).');
    }
  }

  /**
   * @param {object} [filter]
   * @param {string} [filter.search]
   * @param {string} [filter.sku]
   * @param {string} [filter.id]
   * @param {number} [filter.limit]
   * @param {number} [filter.offset]
   * @returns {Promise<object[]>} канонические Product
   */
  async get_products(filter = {}) {
    if (this.mode === 'mock') {
      return this.#mockProducts(filter);
    }

    const params = new URLSearchParams();
    params.set('limit', String(filter.limit || DEFAULT_LIMIT));
    params.set('offset', String(filter.offset || 0));
    params.set('expand', 'uom');
    if (filter.search) params.set('search', String(filter.search));

    const payload = await this.#get(`/entity/product?${params.toString()}`);
    const rows = Array.isArray(payload.rows) ? payload.rows : [];
    const products = rows.map((product) => this.#rememberProduct(product));

    const sku = String(filter.sku || '')
      .trim()
      .toLowerCase();
    const id = String(filter.id || '').trim();
    return products.filter((product) => {
      if (id && product.source.source_id !== id && product.id !== id) return false;
      if (sku && String(product.sku || '').toLowerCase() !== sku) return false;
      return true;
    });
  }

  /**
   * @param {string} productId ECONOMI id (`prd_...`) или source_id МойСклад
   * @param {object} [options]
   * @param {string} [options.price_type]
   * @param {string} [options.priceType]
   * @returns {Promise<object|null>} канонический Price
   */
  async get_price(productId, options = {}) {
    const requestedType = options.price_type || options.priceType || 'retail';
    const product = await this.#loadProduct(productId);
    if (!product) return null;

    const salePrice = this.#pickSalePrice(product, requestedType);
    if (!salePrice) return null;
    return this.#toPrice(product, salePrice, requestedType);
  }

  /**
   * @param {string} productId
   * @param {string} [warehouseId]
   * @returns {Promise<object|null>} канонический Stock
   */
  async get_stock(productId, warehouseId) {
    if (this.mode === 'mock') {
      return this.#mockStock(productId, warehouseId);
    }

    const product = await this.#loadProduct(productId);
    if (!product) return null;

    const sourceId = product.id;
    if (warehouseId) {
      const storeId = this.#resolveWarehouseId(warehouseId);
      const params = new URLSearchParams();
      params.set('filter', `productId=${sourceId};storeId=${storeId}`);
      const payload = await this.#get(`/report/stock/bystore?${params.toString()}`);
      const row = this.#findStockRow(payload, sourceId);
      const store = this.#pickStoreStock(row, storeId);
      return this.#toStock(product, storeId, store || { stock: 0, reserve: 0, inTransit: 0 });
    }

    const params = new URLSearchParams();
    params.set('filter', `product=${this.apiBase}/entity/product/${sourceId}`);
    const payload = await this.#get(`/report/stock/all?${params.toString()}`);
    const row = this.#findStockRow(payload, sourceId) || {};
    return this.#toStock(product, 'wh_all', {
      stock: row.stock,
      reserve: row.reserve,
      inTransit: row.inTransit,
      quantity: row.quantity,
    });
  }

  listWarehouses() {
    if (this.mode !== 'mock') {
      return [];
    }
    return this.data.WAREHOUSES.map((store) => ({
      id: this.#economiWarehouseId(store.id),
      name: store.name,
      source_id: store.id,
    }));
  }

  async mutate(method = 'POST') {
    throw new MoySkladSafetyError(method);
  }

  async #get(path) {
    return this.#request('GET', path);
  }

  async #request(method, path) {
    if (String(method).toUpperCase() !== 'GET') {
      throw new MoySkladSafetyError(method);
    }

    const url = `${this.apiBase}${path.startsWith('/') ? path : `/${path}`}`;
    let response;
    try {
      response = await this.fetchImpl(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/json;charset=utf-8',
          'Accept-Encoding': 'gzip',
        },
      });
    } catch (err) {
      const message = redactSecret(err && err.message ? err.message : String(err), this.token);
      const wrapped = new MoySkladApiError({
        status: 0,
        body: message,
        method: 'GET',
        path,
      });
      throw wrapped;
    }

    const body = redactSecret(await response.text(), this.token);
    if (!response.ok) {
      throw new MoySkladApiError({
        status: response.status,
        body,
        method: 'GET',
        path,
      });
    }

    if (!body) return {};
    try {
      return JSON.parse(body);
    } catch (err) {
      throw new MoySkladApiError({
        status: response.status,
        body,
        method: 'GET',
        path,
      });
    }
  }

  async #loadProduct(productId) {
    if (this.mode === 'mock') {
      return this.#findMockProduct(productId);
    }

    const sourceId = this.#resolveProductId(productId);
    if (this.productCache.has(sourceId)) {
      return this.productCache.get(sourceId);
    }

    const product = await this.#get(`/entity/product/${encodeURIComponent(sourceId)}?expand=uom`);
    this.#rememberProduct(product);
    return product;
  }

  #rememberProduct(product) {
    if (product?.id) {
      this.productCache.set(product.id, product);
      this.productCache.set(this.#economiProductId(product.id), product);
    }
    return this.#toProduct(product);
  }

  #resolveProductId(productId) {
    const raw = String(productId || '').trim();
    const cached = this.productCache.get(raw);
    if (cached?.id) return cached.id;
    if (raw.startsWith('prd_')) {
      for (const [key, product] of this.productCache.entries()) {
        if (this.#economiProductId(product.id) === raw || key === raw) {
          return product.id;
        }
      }
    }
    return raw;
  }

  #resolveWarehouseId(warehouseId) {
    const raw = String(warehouseId || '').trim();
    if (this.mode === 'mock') {
      const store = this.#findWarehouse(raw);
      return store ? store.id : raw;
    }
    if (raw.startsWith('wh_')) return raw.slice(3);
    return raw;
  }

  #pickSalePrice(product, requestedType) {
    const prices = Array.isArray(product.salePrices) ? product.salePrices : [];
    if (requestedType === 'retail' && this.retailPriceType) {
      const exact = prices.find((item) => item.priceType?.name === this.retailPriceType);
      if (exact) return exact;
    }
    if (requestedType === 'dealer' && this.dealerPriceType) {
      const exact = prices.find((item) => item.priceType?.name === this.dealerPriceType);
      if (exact) return exact;
    }

    const mapped = prices.find((item) => this.#mapPriceType(item.priceType) === requestedType);
    if (mapped) return mapped;
    if (requestedType === 'retail') return prices[0] || null;
    return null;
  }

  #mockProducts(filter = {}) {
    const search = String(filter.search || '')
      .trim()
      .toLowerCase();
    const sku = String(filter.sku || '')
      .trim()
      .toLowerCase();
    const id = String(filter.id || '').trim();
    const offset = Number(filter.offset || 0);
    const limit = Number(filter.limit || this.data.PRODUCTS.length);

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
    })
      .slice(offset, offset + limit)
      .map((product) => this.#rememberProduct(product));
  }

  #mockStock(productId, warehouseId) {
    const product = this.#findMockProduct(productId);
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

  #findMockProduct(productId) {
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

  #findStockRow(payload, productId) {
    const rows = Array.isArray(payload?.rows) ? payload.rows : [];
    return (
      rows.find((row) => {
        const href = row.meta?.href || row.product?.meta?.href || '';
        return href.includes(productId) || row.product?.id === productId;
      }) || rows[0] || null
    );
  }

  #pickStoreStock(row, storeId) {
    if (!row) return null;
    const stores = Array.isArray(row.stockByStore) ? row.stockByStore : [];
    const match = stores.find((item) => {
      const href = item.meta?.href || item.store?.meta?.href || '';
      return href.includes(storeId) || item.storeId === storeId || item.store?.id === storeId;
    });
    if (match) {
      return {
        stock: match.stock,
        reserve: match.reserve,
        inTransit: match.inTransit,
        quantity: match.quantity,
      };
    }
    if (row.stock != null || row.reserve != null) {
      return row;
    }
    return null;
  }

  #economiProductId(sourceId) {
    return `prd_${String(sourceId).replace(/-/g, '').slice(0, 16)}`;
  }

  #economiWarehouseId(sourceId) {
    const compact = String(sourceId).replace(/-/g, '');
    return compact.startsWith('wh_') ? compact : `wh_${compact.slice(0, 16)}`;
  }

  #mapPriceType(priceType) {
    const name = String(priceType?.name || '');
    if (this.retailPriceType && name === this.retailPriceType) return 'retail';
    if (this.dealerPriceType && name === this.dealerPriceType) return 'dealer';
    const external = String(priceType?.externalCode || '').toLowerCase();
    if (external) return external;
    const lower = name.toLowerCase();
    if (lower.includes('дилер')) return 'dealer';
    if (lower.includes('закуп')) return 'purchase';
    if (lower.includes('опт')) return 'wholesale';
    if (lower.includes('акци') || lower.includes('promo')) return 'promo';
    if (lower.includes('розниц') || lower.includes('продаж')) return 'retail';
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

  #normalizeAttributes(product) {
    const attributes = product.attributes;
    const out = {};
    if (Array.isArray(attributes)) {
      for (const item of attributes) {
        if (item?.name) out[item.name] = item.value;
      }
    } else if (attributes && typeof attributes === 'object') {
      Object.assign(out, attributes);
    }
    if (product.article && !out.brand && product.attributes?.brand) {
      out.brand = product.attributes.brand;
    }
    return out;
  }

  #toProduct(product) {
    const unitInfo = normalizeUnit(product.uom?.name);
    const attributes = this.#normalizeAttributes(product);
    return {
      id: this.#economiProductId(product.id),
      sku: product.article || product.code || '',
      name: { ru: product.name },
      description: { ru: product.description || '' },
      category: product.pathName || '',
      brand: attributes.brand || product.attributes?.brand || '',
      unit: unitInfo.unit,
      raw_unit: unitInfo.unmapped ? unitInfo.raw_unit : undefined,
      unmapped: unitInfo.unmapped || undefined,
      pack: { qty: 1, unit: unitInfo.unit },
      attributes,
      source: this.#source(product.id),
      version: SCHEMA_VERSION,
      lang: 'ru',
    };
  }

  #toPrice(product, salePrice, priceType) {
    const currency =
      salePrice.currency?.isoCode ||
      salePrice.currency?.name ||
      'RUB';
    return {
      product_id: this.#economiProductId(product.id),
      service_id: null,
      amount: this.#moneyFromMinor(salePrice.value),
      currency: currency === 'руб' ? 'RUB' : currency,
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
    const inTransit = Number(row.inTransit || 0);
    const available =
      row.quantity != null && row.quantity !== ''
        ? Number(row.quantity)
        : Math.max(quantity - reserved, 0);
    const locationId =
      warehouseSourceId === 'wh_all'
        ? 'wh_all'
        : this.#economiWarehouseId(warehouseSourceId);
    return {
      product_id: this.#economiProductId(product.id),
      location_id: locationId,
      quantity: this.#qty(quantity),
      reserved: this.#qty(reserved),
      reserve: this.#qty(reserved),
      inTransit: this.#qty(inTransit),
      available: this.#qty(available),
      unit: unitInfo.unit,
      availability: this.#availability(available, inTransit),
      as_of: new Date().toISOString(),
      version: SCHEMA_VERSION,
    };
  }
}

module.exports = {
  MoySkladAdapter,
  MoySkladApiError,
  MoySkladSafetyError,
  SCHEMA_VERSION,
  redactSecret,
};
