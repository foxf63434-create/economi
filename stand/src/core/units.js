'use strict';

/** Справочник ОКЕИ по ECONOMI-002 §2.3. */
const UNITS = {
  шт: '796',
  'шт.': '796',
  кг: '166',
  л: '112',
  упак: '778',
  упаковка: '778',
  'усл. ед.': '876',
  м: '006',
  'м.': '006',
};

function normalizeUnit(rawUnit) {
  const key = String(rawUnit || '')
    .trim()
    .toLowerCase();
  const mapped = UNITS[key] || UNITS[String(rawUnit || '').trim()];
  if (mapped) {
    return { unit: mapped, raw_unit: rawUnit, unmapped: false };
  }
  return { unit: null, raw_unit: rawUnit || null, unmapped: true };
}

module.exports = { UNITS, normalizeUnit };
