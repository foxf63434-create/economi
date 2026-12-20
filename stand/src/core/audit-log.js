'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const GENESIS_HASH = `sha256:${'0'.repeat(64)}`;

function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function sha256(text) {
  return `sha256:${crypto.createHash('sha256').update(text).digest('hex')}`;
}

function hashPayload(payload) {
  return sha256(stableStringify(payload == null ? {} : payload));
}

class AuditLog {
  constructor(options = {}) {
    this.filePath =
      options.filePath || path.join(__dirname, '..', '..', 'data', 'audit.ndjson');
    this.connectorId = options.connectorId || 'cn_stand_moysklad_demo';
    this.memoryOnly = Boolean(options.memoryOnly);
    this.entries = [];
    this.seq = 0;
    this.lastHash = GENESIS_HASH;
    if (!this.memoryOnly) {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      this.#loadExisting();
    }
  }

  append(event) {
    this.seq += 1;
    const payload = event.payload == null ? {} : event.payload;
    const record = {
      event_id: event.event_id || `evt_${crypto.randomBytes(8).toString('hex')}`,
      trace_id: event.trace_id || `trc_${crypto.randomBytes(8).toString('hex')}`,
      seq: this.seq,
      type: event.type,
      occurred_at: event.occurred_at || new Date().toISOString(),
      connector_id: event.connector_id || this.connectorId,
      actor: event.actor || {},
      policy: event.policy || null,
      payload,
      payload_hash: hashPayload(payload),
      snapshot: event.snapshot || { schema_version: '0.1' },
      prev_hash: this.lastHash,
    };
    record.entry_hash = sha256(stableStringify({ ...record, entry_hash: undefined }));
    this.entries.push(record);
    this.lastHash = record.entry_hash;
    if (!this.memoryOnly) {
      fs.appendFileSync(this.filePath, `${JSON.stringify(record)}\n`, 'utf8');
    }
    return record;
  }

  list() {
    return this.entries.slice();
  }

  verify() {
    let prev = GENESIS_HASH;
    for (const entry of this.entries) {
      if (entry.prev_hash !== prev) {
        return { ok: false, reason: `prev_hash_mismatch_at_seq_${entry.seq}` };
      }
      const expected = sha256(stableStringify({ ...entry, entry_hash: undefined }));
      if (entry.entry_hash !== expected) {
        return { ok: false, reason: `entry_hash_mismatch_at_seq_${entry.seq}` };
      }
      if (entry.payload_hash !== hashPayload(entry.payload)) {
        return { ok: false, reason: `payload_hash_mismatch_at_seq_${entry.seq}` };
      }
      prev = entry.entry_hash;
    }
    return { ok: true, entries: this.entries.length, last_hash: prev };
  }

  #loadExisting() {
    if (!fs.existsSync(this.filePath)) return;
    const lines = fs
      .readFileSync(this.filePath, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    for (const line of lines) {
      const entry = JSON.parse(line);
      this.entries.push(entry);
      this.seq = entry.seq;
      this.lastHash = entry.entry_hash;
    }
  }
}

module.exports = {
  AuditLog,
  GENESIS_HASH,
  sha256,
  hashPayload,
  stableStringify,
};
