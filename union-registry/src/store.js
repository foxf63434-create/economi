'use strict';

const fs = require('fs');
const path = require('path');
const { createAuditLog } = require('./audit');

function emptyState() {
  return {
    accounts: {},
    agents: {},
    mandates: {},
    passports: {},
    sessions: {},
    emailIndex: {},
    reputation: {},
    registry: {
      updated_at: null,
      passports: {},
      revocations: [],
    },
    disclosures: [],
  };
}

function createStore(options = {}) {
  const persistPath = options.persistPath || process.env.UNION_STORE_PATH || null;
  let state = emptyState();
  const audit = createAuditLog();

  function load() {
    if (!persistPath) return;
    try {
      const raw = fs.readFileSync(persistPath, 'utf8');
      const parsed = JSON.parse(raw);
      state = { ...emptyState(), ...parsed };
      if (!state.registry) state.registry = emptyState().registry;
      audit.replaceAll(state.disclosures || []);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  function save() {
    state.disclosures = audit.snapshot();
    if (!persistPath) return;
    fs.mkdirSync(path.dirname(persistPath), { recursive: true });
    const tmp = `${persistPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, persistPath);
  }

  function touchRegistry() {
    state.registry.updated_at = new Date().toISOString();
  }

  load();

  return {
    getState: () => state,
    audit,
    save,
    persistPath,
    touchRegistry,
    reset() {
      state = emptyState();
      audit.replaceAll([]);
      save();
    },
  };
}

module.exports = { createStore, emptyState };
