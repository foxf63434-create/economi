'use strict';

const crypto = require('crypto');

const GENESIS_HASH = `sha256:${'0'.repeat(64)}`;

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function hashEntry(fields) {
  const digest = crypto.createHash('sha256').update(canonicalJson(fields), 'utf8').digest('hex');
  return `sha256:${digest}`;
}

function createAuditLog(initialEntries = []) {
  const entries = Array.isArray(initialEntries) ? initialEntries.slice() : [];

  function lastHash() {
    if (entries.length === 0) return GENESIS_HASH;
    return entries[entries.length - 1].entry_hash;
  }

  function append(record) {
    const seq = entries.length + 1;
    const prev_hash = lastHash();
    const body = {
      seq,
      prev_hash,
      occurred_at: record.occurred_at,
      requester: record.requester,
      case_id: record.case_id,
      basis: record.basis,
      passport_id: record.passport_id,
      fields_requested: record.fields_requested,
      result: record.result,
    };
    const entry = {
      ...body,
      entry_hash: hashEntry(body),
    };
    entries.push(entry);
    return entry;
  }

  function verifyChain() {
    let prev = GENESIS_HASH;
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      if (entry.seq !== i + 1) return false;
      if (entry.prev_hash !== prev) return false;
      const body = {
        seq: entry.seq,
        prev_hash: entry.prev_hash,
        occurred_at: entry.occurred_at,
        requester: entry.requester,
        case_id: entry.case_id,
        basis: entry.basis,
        passport_id: entry.passport_id,
        fields_requested: entry.fields_requested,
        result: entry.result,
      };
      if (entry.entry_hash !== hashEntry(body)) return false;
      prev = entry.entry_hash;
    }
    return true;
  }

  function list() {
    return entries.slice();
  }

  function snapshot() {
    return entries.slice();
  }

  function replaceAll(nextEntries) {
    entries.length = 0;
    for (const entry of nextEntries || []) entries.push(entry);
  }

  return { append, verifyChain, list, snapshot, replaceAll, GENESIS_HASH };
}

module.exports = {
  GENESIS_HASH,
  canonicalJson,
  hashEntry,
  createAuditLog,
};
