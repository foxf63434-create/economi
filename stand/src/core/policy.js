'use strict';

const fs = require('fs');
const path = require('path');
const { parseYaml } = require('./yaml');

function loadPolicy(filePath) {
  const resolved = filePath || path.join(__dirname, '..', '..', 'config', 'policy.yaml');
  const raw = fs.readFileSync(resolved, 'utf8');
  return parseYaml(raw);
}

function pickFields(entity, allowed) {
  if (!entity || typeof entity !== 'object') return entity;
  if (!Array.isArray(allowed) || allowed.length === 0) return {};
  const out = {};
  for (const field of allowed) {
    if (Object.prototype.hasOwnProperty.call(entity, field) && entity[field] !== undefined) {
      out[field] = entity[field];
    }
  }
  return out;
}

function findRule(policy, trust) {
  const rules = Array.isArray(policy.rules) ? policy.rules : [];
  return rules.find((rule) => rule.agent_trust === trust) || null;
}

function isHiddenPriceType(policy, priceType) {
  const hidden = Array.isArray(policy.hidden_always) ? policy.hidden_always : [];
  return hidden.includes(`Price.${priceType}`);
}

/**
 * Проверка default-deny: операция, уровень доверия и тип цены.
 */
function evaluatePolicy(policy, request) {
  const decisionBase = {
    policy_version: policy.policy_version,
    default: policy.default || 'deny',
  };

  if (!policy || policy.default !== 'deny') {
    return {
      ...decisionBase,
      decision: 'deny',
      rule: 'invalid_policy',
      reason: 'policy_must_be_default_deny',
    };
  }

  const trust = request.trust || 'anonymous';
  const operation = request.operation;
  const priceType = request.price_type || null;

  if (trust === 'anonymous') {
    const anonOps = policy.anonymous_public?.operations || [];
    if (!anonOps.includes(operation)) {
      return {
        ...decisionBase,
        decision: 'deny',
        rule: 'anonymous_public',
        reason: 'anonymous_operation_denied',
      };
    }
  }

  const rule = findRule(policy, trust);
  if (!rule) {
    return {
      ...decisionBase,
      decision: 'deny',
      rule: 'default-deny',
      reason: `no_rule_for_trust:${trust}`,
    };
  }

  const operations = Array.isArray(rule.operations) ? rule.operations : [];
  if (!operations.includes(operation)) {
    return {
      ...decisionBase,
      decision: 'deny',
      rule: trust,
      reason: `operation_denied:${operation}`,
    };
  }

  if (operation === 'get_price' && priceType) {
    if (isHiddenPriceType(policy, priceType) || priceType === 'purchase') {
      const escalation = policy.escalation || {};
      const needsEscalation =
        priceType === (escalation.price_type || 'dealer') && escalation.require_human !== false;
      return {
        ...decisionBase,
        decision: 'deny',
        rule: trust,
        reason: needsEscalation ? escalation.reason || 'dealer_price_requires_owner' : `price_type_denied:${priceType}`,
        escalate: needsEscalation,
        price_type: priceType,
      };
    }

    const allowedTypes = Array.isArray(rule.price_types_allowed) ? rule.price_types_allowed : [];
    if (!allowedTypes.includes(priceType)) {
      return {
        ...decisionBase,
        decision: 'deny',
        rule: trust,
        reason: `price_type_denied:${priceType}`,
        escalate: priceType === 'dealer',
        price_type: priceType,
      };
    }
  }

  return {
    ...decisionBase,
    decision: 'allow',
    rule: trust,
    reason: 'matched_rule',
    fields: rule.fields || {},
    price_types_allowed: rule.price_types_allowed || [],
  };
}

function applyFieldPolicy(entityName, payload, decision) {
  if (!decision || decision.decision !== 'allow') return null;
  const allowed = decision.fields?.[entityName] || [];
  if (Array.isArray(payload)) {
    return payload.map((item) => pickFields(item, allowed));
  }
  return pickFields(payload, allowed);
}

module.exports = {
  loadPolicy,
  evaluatePolicy,
  applyFieldPolicy,
  pickFields,
};
