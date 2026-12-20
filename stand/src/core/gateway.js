'use strict';

const crypto = require('crypto');
const { MoySkladAdapter, MoySkladApiError } = require('../adapters/moysklad');
const { loadPolicy, evaluatePolicy, applyFieldPolicy } = require('./policy');
const { loadDemoPassport, parsePassport, validatePassport } = require('./passport');
const { AuditLog } = require('./audit-log');
const { loadEnv } = require('./env');

class ConnectorGateway {
  constructor(options = {}) {
    loadEnv();
    this.policy = options.policy || loadPolicy(options.policyPath);
    this.adapter =
      options.adapter ||
      new MoySkladAdapter({
        connectorId: this.policy.connector_id,
        mode: options.mode,
      });
    this.audit = options.audit || new AuditLog({ connectorId: this.policy.connector_id, filePath: options.auditPath, memoryOnly: options.memoryOnly });
    this.demoPassport = options.demoPassport || loadDemoPassport(options.passportPath);
    this.escalations = [];
  }

  resolvePassport(input, { useDemoIfMissing = true } = {}) {
    const parsed = parsePassport(input);
    if (parsed) return parsed;
    if (useDemoIfMissing) return this.demoPassport;
    return null;
  }

  async getProducts(filter, passportInput) {
    return this.#handleRead({
      operation: 'get_products',
      entity: 'Product',
      passportInput,
      requestPayload: { filter },
      read: async () => this.adapter.get_products(filter || {}),
    });
  }

  async getPrice(productId, options, passportInput) {
    const priceType = options?.price_type || options?.priceType || 'retail';
    return this.#handleRead({
      operation: 'get_price',
      entity: 'Price',
      passportInput,
      priceType,
      requestPayload: { productId, price_type: priceType },
      read: async () => this.adapter.get_price(productId, { price_type: priceType }),
    });
  }

  async getStock(productId, warehouseId, passportInput) {
    return this.#handleRead({
      operation: 'get_stock',
      entity: 'Stock',
      passportInput,
      requestPayload: { productId, warehouseId: warehouseId || null },
      read: async () => this.adapter.get_stock(productId, warehouseId),
    });
  }

  listAudit() {
    return {
      verification: this.audit.verify(),
      events: this.audit.list(),
      escalations: this.escalations.slice(),
    };
  }

  async #handleRead(ctx) {
    const traceId = `trc_${crypto.randomBytes(8).toString('hex')}`;
    const passport = this.resolvePassport(ctx.passportInput);
    const passportCheck = validatePassport(passport);
    const actor = passportCheck.actor || {
      agent_id: passport?.agent_id || null,
      principal_id: passport?.principal?.principal_id || null,
      mandate_id: passport?.principal?.delegation?.mandate_id || null,
    };

    this.audit.append({
      trace_id: traceId,
      type: 'agent.request',
      actor,
      payload: {
        operation: ctx.operation,
        ...ctx.requestPayload,
        passport_ok: passportCheck.ok,
        trust: passportCheck.trust,
      },
    });

    if (!passportCheck.ok) {
      const deny = {
        policy_version: this.policy.policy_version,
        decision: 'deny',
        rule: 'passport',
        reason: passportCheck.reason,
      };
      this.audit.append({
        trace_id: traceId,
        type: 'policy.decision',
        actor,
        policy: deny,
        payload: { operation: ctx.operation },
      });
      return {
        ok: false,
        status: 401,
        trace_id: traceId,
        error: 'passport_invalid',
        reason: passportCheck.reason,
        policy: deny,
      };
    }

    const decision = evaluatePolicy(this.policy, {
      trust: passportCheck.trust,
      operation: ctx.operation,
      price_type: ctx.priceType || null,
    });

    this.audit.append({
      trace_id: traceId,
      type: 'policy.decision',
      actor,
      policy: {
        policy_version: decision.policy_version,
        decision: decision.decision,
        rule: decision.rule,
        reason: decision.reason,
      },
      payload: {
        operation: ctx.operation,
        price_type: ctx.priceType || null,
      },
    });

    if (decision.decision !== 'allow') {
      let escalation = null;
      if (decision.escalate) {
        escalation = this.#createEscalation({
          traceId,
          actor,
          productId: ctx.requestPayload.productId,
          priceType: ctx.priceType,
          reason: decision.reason,
        });
        this.audit.append({
          trace_id: traceId,
          type: 'owner.confirmation_requested',
          actor,
          policy: {
            policy_version: decision.policy_version,
            decision: 'deny',
            rule: decision.rule,
          },
          payload: escalation,
        });
      }

      return {
        ok: false,
        status: 403,
        trace_id: traceId,
        error: 'default_deny',
        reason: decision.reason,
        policy: decision,
        escalation,
      };
    }

    let raw;
    try {
      raw = await ctx.read();
    } catch (err) {
      if (err instanceof MoySkladApiError) {
        this.audit.append({
          trace_id: traceId,
          type: 'source.read',
          actor,
          payload: {
            operation: ctx.operation,
            found: false,
            mode: this.adapter.mode,
            http_status: err.status,
          },
        });
        return {
          ok: false,
          status: err.status || 502,
          trace_id: traceId,
          error: 'moysklad_api_error',
          http_status: err.status,
          message: err.body,
          policy: decision,
        };
      }
      throw err;
    }
    this.audit.append({
      trace_id: traceId,
      type: 'source.read',
      actor,
      payload: {
        operation: ctx.operation,
        found: raw != null && !(Array.isArray(raw) && raw.length === 0),
        mode: this.adapter.mode,
      },
    });

    if (raw == null) {
      return {
        ok: false,
        status: 404,
        trace_id: traceId,
        error: 'not_found',
        policy: decision,
      };
    }

    const data = applyFieldPolicy(ctx.entity, raw, decision);
    this.audit.append({
      trace_id: traceId,
      type: 'response.sent',
      actor,
      policy: {
        policy_version: decision.policy_version,
        decision: 'allow',
        rule: decision.rule,
      },
      payload: {
        operation: ctx.operation,
        entity: ctx.entity,
      },
    });

    return {
      ok: true,
      status: 200,
      trace_id: traceId,
      policy: {
        decision: 'allow',
        rule: decision.rule,
        policy_version: decision.policy_version,
      },
      data,
    };
  }

  #createEscalation({ traceId, actor, productId, priceType, reason }) {
    const ticket = {
      ticket_id: `esc_${crypto.randomBytes(6).toString('hex')}`,
      status: 'pending_owner',
      action: this.policy.escalation?.action || 'owner.confirmation_requested',
      product_id: productId,
      price_type: priceType,
      reason,
      requested_by: actor,
      created_at: new Date().toISOString(),
      trace_id: traceId,
      message:
        'Дилерская цена закрыта политикой default-deny. Создана заявка на подтверждение владельцу.',
    };
    this.escalations.push(ticket);
    return ticket;
  }
}

module.exports = { ConnectorGateway };
