'use strict';

const fs = require('fs');
const path = require('path');

const STAND_ROOT = path.join(__dirname, '..', '..');

function parseEnvFile(text) {
  const result = {};
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    if (!key) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

function applyEnv(values) {
  for (const [key, value] of Object.entries(values)) {
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

/**
 * Загружает stand/.env.local, затем stand/.env.
 * Уже заданные process.env не перезаписываются.
 */
function loadEnv(options = {}) {
  const root = options.root || STAND_ROOT;
  const files = options.files || ['.env.local', '.env'];
  const loaded = [];
  for (const file of files) {
    const fullPath = path.isAbsolute(file) ? file : path.join(root, file);
    if (!fs.existsSync(fullPath)) continue;
    applyEnv(parseEnvFile(fs.readFileSync(fullPath, 'utf8')));
    loaded.push(fullPath);
  }
  return { loaded };
}

function resolveMoySkladMode(explicitMode) {
  const mode = String(explicitMode || process.env.MOYSKLAD_MODE || '')
    .trim()
    .toLowerCase();
  if (mode === 'live' || mode === 'mock') return mode;
  return process.env.MOYSKLAD_TOKEN ? 'live' : 'mock';
}

function getMoySkladConfig(overrides = {}) {
  const token = overrides.token != null ? overrides.token : process.env.MOYSKLAD_TOKEN || '';
  return {
    mode: resolveMoySkladMode(overrides.mode),
    token,
    apiBase: (
      overrides.apiBase ||
      process.env.MOYSKLAD_API_BASE ||
      'https://api.moysklad.ru/api/remap/1.2'
    ).replace(/\/$/, ''),
    retailPriceType: overrides.retailPriceType || process.env.MOYSKLAD_RETAIL_PRICE_TYPE || '',
    dealerPriceType: overrides.dealerPriceType || process.env.MOYSKLAD_DEALER_PRICE_TYPE || '',
  };
}

module.exports = {
  loadEnv,
  parseEnvFile,
  resolveMoySkladMode,
  getMoySkladConfig,
  STAND_ROOT,
};
