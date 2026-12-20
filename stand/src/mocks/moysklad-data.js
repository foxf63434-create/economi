'use strict';

/**
 * Реалистичные мок-данные в форме ответов МойСклад JSON API 1.2.
 * Реальный API не вызывается. Цены источника — в минорных единицах (копейках).
 *
 * Соответствие будущим методам:
 * - GET /api/remap/1.2/entity/product
 * - GET /api/remap/1.2/entity/product/{id}
 * - GET /api/remap/1.2/entity/store
 * - GET /api/remap/1.2/report/stock/bystore
 */

const PRICE_TYPES = {
  retail: {
    meta: {
      href: 'https://api.moysklad.ru/api/remap/1.2/context/companysettings/pricetype/a1111111-1111-4111-8111-111111111111',
      type: 'pricetype',
    },
    id: 'a1111111-1111-4111-8111-111111111111',
    name: 'Цена продажи',
    externalCode: 'retail',
  },
  dealer: {
    meta: {
      href: 'https://api.moysklad.ru/api/remap/1.2/context/companysettings/pricetype/b2222222-2222-4222-8222-222222222222',
      type: 'pricetype',
    },
    id: 'b2222222-2222-4222-8222-222222222222',
    name: 'Дилерская',
    externalCode: 'dealer',
  },
  purchase: {
    meta: {
      href: 'https://api.moysklad.ru/api/remap/1.2/context/companysettings/pricetype/c3333333-3333-4333-8333-333333333333',
      type: 'pricetype',
    },
    id: 'c3333333-3333-4333-8333-333333333333',
    name: 'Закупочная',
    externalCode: 'purchase',
  },
};

const WAREHOUSES = [
  {
    meta: {
      href: 'https://api.moysklad.ru/api/remap/1.2/entity/store/d4444444-4444-4444-8444-444444444444',
      type: 'store',
    },
    id: 'd4444444-4444-4444-8444-444444444444',
    name: 'Основной склад',
    address: 'г. Москва, ул. Складская, д. 12',
  },
  {
    meta: {
      href: 'https://api.moysklad.ru/api/remap/1.2/entity/store/e5555555-5555-4555-8555-555555555555',
      type: 'store',
    },
    id: 'e5555555-5555-4555-8555-555555555555',
    name: 'Розничный магазин на Тверской',
    address: 'г. Москва, ул. Тверская, д. 7',
  },
];

function salePrice(typeKey, kopecks) {
  const priceType = PRICE_TYPES[typeKey];
  return {
    value: kopecks,
    currency: {
      meta: {
        href: 'https://api.moysklad.ru/api/remap/1.2/entity/currency/f6666666-6666-4666-8666-666666666666',
        type: 'currency',
      },
      isoCode: 'RUB',
    },
    priceType,
  };
}

const PRODUCTS = [
  {
    meta: {
      href: 'https://api.moysklad.ru/api/remap/1.2/entity/product/11111111-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
      type: 'product',
    },
    id: '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
    name: 'Перфоратор Bosch GBH 2-26 DRE',
    description: 'Перфоратор SDS-plus, 800 Вт, 2.7 Дж. Для бетона и кирпича.',
    article: 'BOSCH-GBH226',
    code: '00041',
    pathName: 'Электроинструмент/Перфораторы',
    uom: { name: 'шт' },
    vat: 20,
    vatEnabled: true,
    buyPrice: { value: 812000 },
    supplier: { name: 'ООО «ИнструментОпт»' },
    salePrices: [
      salePrice('retail', 1299000),
      salePrice('dealer', 1049000),
      salePrice('purchase', 812000),
    ],
    attributes: { brand: 'Bosch', power_w: '800' },
  },
  {
    meta: {
      href: 'https://api.moysklad.ru/api/remap/1.2/entity/product/11111111-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
      type: 'product',
    },
    id: '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
    name: 'Кабель ВВГнг(А)-LS 3х2.5',
    description: 'Силовой кабель для стационарной прокладки, бухта 100 м.',
    article: 'VVG-3X25-100',
    code: '00078',
    pathName: 'Кабель и провод',
    uom: { name: 'упак' },
    vat: 20,
    vatEnabled: true,
    buyPrice: { value: 645000 },
    supplier: { name: 'АО «Камкабель»' },
    salePrices: [
      salePrice('retail', 899000),
      salePrice('dealer', 742000),
      salePrice('purchase', 645000),
    ],
    attributes: { brand: 'Камкабель', length_m: '100' },
  },
  {
    meta: {
      href: 'https://api.moysklad.ru/api/remap/1.2/entity/product/11111111-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
      type: 'product',
    },
    id: '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
    name: 'Перчатки х/б с ПВХ, 10 класс',
    description: 'Рабочие перчатки, упаковка 12 пар.',
    article: 'GLOVE-PVC-10',
    code: '00102',
    pathName: 'СИЗ',
    uom: { name: 'упак' },
    vat: 20,
    vatEnabled: true,
    buyPrice: { value: 18600 },
    supplier: { name: 'ООО «СпецодеждаСнаб»' },
    salePrices: [
      salePrice('retail', 34900),
      salePrice('dealer', 26800),
      salePrice('purchase', 18600),
    ],
    attributes: { brand: 'СпецодеждаСнаб', pack_pairs: '12' },
  },
  {
    meta: {
      href: 'https://api.moysklad.ru/api/remap/1.2/entity/product/11111111-aaaa-4aaa-8aaa-aaaaaaaaaaa4',
      type: 'product',
    },
    id: '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaa4',
    name: 'Краска фасадная белая, 10 л',
    description: 'Акриловая фасадная краска, ведро 10 л.',
    article: 'PAINT-FAS-10',
    code: '00155',
    pathName: 'ЛКМ',
    uom: { name: 'шт' },
    vat: 20,
    vatEnabled: true,
    buyPrice: { value: 214000 },
    supplier: { name: 'ООО «Лакра»' },
    salePrices: [
      salePrice('retail', 329000),
      salePrice('dealer', 271000),
      salePrice('purchase', 214000),
    ],
    attributes: { brand: 'Лакра', volume_l: '10' },
  },
  {
    meta: {
      href: 'https://api.moysklad.ru/api/remap/1.2/entity/product/11111111-aaaa-4aaa-8aaa-aaaaaaaaaaa5',
      type: 'product',
    },
    id: '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaa5',
    name: 'Саморезы кровельные 4.8х35, 1 кг',
    description: 'Оцинкованные кровельные саморезы с EPDM-шайбой.',
    article: 'SCR-ROOF-4835',
    code: '00190',
    pathName: 'Крепёж',
    uom: { name: 'кг' },
    vat: 20,
    vatEnabled: true,
    buyPrice: { value: 31200 },
    supplier: { name: 'ООО «КрепМаркет»' },
    salePrices: [
      salePrice('retail', 54000),
      salePrice('dealer', 41800),
      salePrice('purchase', 31200),
    ],
    attributes: { brand: 'КрепМаркет', coating: 'zinc' },
  },
];

const STOCK = [
  { productId: PRODUCTS[0].id, warehouseId: WAREHOUSES[0].id, stock: 14, reserve: 2, inTransit: 4 },
  { productId: PRODUCTS[0].id, warehouseId: WAREHOUSES[1].id, stock: 3, reserve: 1, inTransit: 0 },
  { productId: PRODUCTS[1].id, warehouseId: WAREHOUSES[0].id, stock: 27, reserve: 5, inTransit: 10 },
  { productId: PRODUCTS[1].id, warehouseId: WAREHOUSES[1].id, stock: 6, reserve: 0, inTransit: 0 },
  { productId: PRODUCTS[2].id, warehouseId: WAREHOUSES[0].id, stock: 80, reserve: 12, inTransit: 0 },
  { productId: PRODUCTS[2].id, warehouseId: WAREHOUSES[1].id, stock: 18, reserve: 2, inTransit: 0 },
  { productId: PRODUCTS[3].id, warehouseId: WAREHOUSES[0].id, stock: 9, reserve: 1, inTransit: 6 },
  { productId: PRODUCTS[3].id, warehouseId: WAREHOUSES[1].id, stock: 2, reserve: 0, inTransit: 0 },
  { productId: PRODUCTS[4].id, warehouseId: WAREHOUSES[0].id, stock: 41.5, reserve: 3, inTransit: 0 },
  { productId: PRODUCTS[4].id, warehouseId: WAREHOUSES[1].id, stock: 0, reserve: 0, inTransit: 8 },
];

const DEMO_PRODUCT_ID = PRODUCTS[0].id;
const DEMO_WAREHOUSE_ID = WAREHOUSES[0].id;

module.exports = {
  organization: {
    name: 'ООО «СеверСнаб»',
    inn: '7701234567',
  },
  PRICE_TYPES,
  WAREHOUSES,
  PRODUCTS,
  STOCK,
  DEMO_PRODUCT_ID,
  DEMO_WAREHOUSE_ID,
};
