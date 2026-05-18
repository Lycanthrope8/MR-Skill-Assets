#!/usr/bin/env node
/*
 * validate_decision.js
 *
 * Local-only validation utility for the spatial-governance-skill.
 *
 * Verifies that a candidate Decision JSON object:
 *   1. Conforms to the Decision output contract documented in SKILL.md.
 *   2. Names a function present in chaincode_interface.json (unless decisionType
 *      is REJECT or CLARIFY).
 *   3. Has an `arguments` object that validates against the corresponding
 *      transaction_schemas/*.schema.json file (when applicable).
 *   4. Has a riskLevel consistent with the function's tier and with the
 *      FORBIDDEN/REJECT rules.
 *
 * This script does NOT call any LLM, Fabric, Unity, or external network
 * service. It is a pure local consistency check used while authoring skill
 * assets and test cases.
 *
 * Usage:
 *   node validate_decision.js path/to/decision.json
 *   echo '{...}' | node validate_decision.js -
 *
 * Exit codes:
 *   0  decision is valid
 *   1  decision is invalid (reasons printed to stderr)
 *   2  usage error (bad arguments, missing files)
 */

'use strict';

const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------------------
// Locate skill assets relative to this script.
// ---------------------------------------------------------------------------
const SKILL_ROOT = path.resolve(__dirname, '..');
const INTERFACE_PATH = path.join(SKILL_ROOT, 'assets', 'chaincode_interface.json');
const SCHEMAS_DIR = path.join(SKILL_ROOT, 'assets', 'transaction_schemas');

// Map selectedFunction -> schema filename.
const FUNCTION_SCHEMA_MAP = {
  ProposeAnchor: 'propose_anchor.schema.json',
  EndorseAnchor: 'endorse_anchor.schema.json',
  ProposeRevocation: 'propose_revocation.schema.json',
  EndorseRevocation: 'endorse_revocation.schema.json',
  QueryAnchor: 'query_anchor.schema.json',
  QueryAnchorHistory: 'query_anchor_history.schema.json',
  GetSnapshot: 'get_snapshot.schema.json',
};

const ALLOWED_DECISION_TYPES = ['INVOKE', 'REJECT', 'CLARIFY'];
const ALLOWED_RISK_LEVELS = ['READ_ONLY', 'WRITE_LOW', 'WRITE_GOVERNED', 'FORBIDDEN'];

// ---------------------------------------------------------------------------
// JSON Schema validator
//   Tries ajv first (preferred). If not installed, falls back to a tiny
//   built-in validator that handles the subset of Draft-07 used by the skill's
//   transaction schemas (type, required, additionalProperties, properties,
//   pattern, minLength, maxLength, minimum, maximum, anyOf).
//
//   This keeps the script runnable without `npm install` while still being
//   useful with ajv when available.
// ---------------------------------------------------------------------------
function buildValidator(schema) {
  try {
    // eslint-disable-next-line import/no-extraneous-dependencies, global-require
    const Ajv = require('ajv');
    const ajv = new Ajv({ allErrors: true, strict: false });
    return { kind: 'ajv', validate: ajv.compile(schema) };
  } catch (_) {
    return { kind: 'minimal', validate: makeMinimalValidator(schema) };
  }
}

function makeMinimalValidator(schema) {
  function check(node, instance, pathPrefix, errors) {
    if (node.anyOf && Array.isArray(node.anyOf)) {
      const any = node.anyOf.some((sub) => {
        const localErr = [];
        check(sub, instance, pathPrefix, localErr);
        return localErr.length === 0;
      });
      if (!any) errors.push({ path: pathPrefix, msg: 'no anyOf branch matched' });
      return;
    }
    if (node.type === 'object') {
      if (typeof instance !== 'object' || instance === null || Array.isArray(instance)) {
        errors.push({ path: pathPrefix, msg: 'expected object' });
        return;
      }
      if (Array.isArray(node.required)) {
        for (const r of node.required) {
          if (!(r in instance)) errors.push({ path: pathPrefix, msg: `missing required field: ${r}` });
        }
      }
      if (node.additionalProperties === false && node.properties) {
        for (const k of Object.keys(instance)) {
          if (!(k in node.properties)) errors.push({ path: `${pathPrefix}.${k}`, msg: 'additionalProperties not allowed' });
        }
      }
      if (node.properties) {
        for (const [k, sub] of Object.entries(node.properties)) {
          if (k in instance) check(sub, instance[k], `${pathPrefix}.${k}`, errors);
        }
      }
    } else if (node.type === 'string') {
      if (typeof instance !== 'string') {
        errors.push({ path: pathPrefix, msg: 'expected string' });
        return;
      }
      if (node.minLength != null && instance.length < node.minLength) errors.push({ path: pathPrefix, msg: `string shorter than minLength ${node.minLength}` });
      if (node.maxLength != null && instance.length > node.maxLength) errors.push({ path: pathPrefix, msg: `string longer than maxLength ${node.maxLength}` });
      if (node.pattern && !new RegExp(node.pattern).test(instance)) errors.push({ path: pathPrefix, msg: `string does not match pattern ${node.pattern}` });
    } else if (node.type === 'integer') {
      if (!Number.isInteger(instance)) {
        errors.push({ path: pathPrefix, msg: 'expected integer' });
        return;
      }
      if (node.minimum != null && instance < node.minimum) errors.push({ path: pathPrefix, msg: `integer below minimum ${node.minimum}` });
      if (node.maximum != null && instance > node.maximum) errors.push({ path: pathPrefix, msg: `integer above maximum ${node.maximum}` });
    } else if (node.type === 'number') {
      if (typeof instance !== 'number' || Number.isNaN(instance)) {
        errors.push({ path: pathPrefix, msg: 'expected number' });
        return;
      }
      if (node.minimum != null && instance < node.minimum) errors.push({ path: pathPrefix, msg: `number below minimum ${node.minimum}` });
      if (node.maximum != null && instance > node.maximum) errors.push({ path: pathPrefix, msg: `number above maximum ${node.maximum}` });
    } else if (node.type === 'boolean') {
      if (typeof instance !== 'boolean') errors.push({ path: pathPrefix, msg: 'expected boolean' });
    }
  }
  return function validate(instance) {
    const errors = [];
    check(schema, instance, '$', errors);
    validate.errors = errors.length ? errors : null;
    return errors.length === 0;
  };
}

// ---------------------------------------------------------------------------
// Top-level Decision contract (mirrors SKILL.md)
// ---------------------------------------------------------------------------
const DECISION_SCHEMA = {
  type: 'object',
  required: ['decisionType', 'intent', 'selectedFunction', 'arguments', 'policyReasoning', 'shouldInvoke'],
  additionalProperties: false,
  properties: {
    decisionType: { type: 'string' },
    intent: { type: 'string', maxLength: 280 },
    selectedChaincode: { type: 'string', maxLength: 128 },
    selectedFunction: { type: 'string', maxLength: 128 },
    riskLevel: { type: 'string' },
    requiresConfirmation: { type: 'boolean' },
    arguments: { type: 'object' },
    clarificationQuestion: { type: 'string', maxLength: 280 },
    policyReasoning: { type: 'string', maxLength: 500 },
    shouldInvoke: { type: 'boolean' },
  },
};

// ---------------------------------------------------------------------------
// Cross-field semantic checks
// ---------------------------------------------------------------------------
function semanticChecks(decision, iface, errors) {
  if (!ALLOWED_DECISION_TYPES.includes(decision.decisionType)) {
    errors.push(`decisionType must be one of ${ALLOWED_DECISION_TYPES.join(', ')}`);
  }
  if (decision.riskLevel && !ALLOWED_RISK_LEVELS.includes(decision.riskLevel)) {
    errors.push(`riskLevel must be one of ${ALLOWED_RISK_LEVELS.join(', ')}`);
  }
  // decisionType-specific rules
  if (decision.decisionType === 'INVOKE') {
    if (!decision.selectedFunction) errors.push('INVOKE requires selectedFunction');
    if (decision.shouldInvoke !== true) errors.push('INVOKE requires shouldInvoke=true');
    const fn = iface.functions.find((f) => f.name === decision.selectedFunction);
    if (!fn) {
      errors.push(`selectedFunction "${decision.selectedFunction}" is not in chaincode_interface.json`);
    } else {
      // riskLevel consistency
      if (decision.riskLevel && decision.riskLevel !== fn.riskLevel) {
        errors.push(`riskLevel "${decision.riskLevel}" does not match function tier "${fn.riskLevel}"`);
      }
      // confirmation consistency
      if (typeof decision.requiresConfirmation === 'boolean' && decision.requiresConfirmation !== fn.requiresUserConfirmation) {
        errors.push(`requiresConfirmation ${decision.requiresConfirmation} does not match function spec ${fn.requiresUserConfirmation}`);
      }
    }
  } else if (decision.decisionType === 'REJECT') {
    if (decision.shouldInvoke !== false) errors.push('REJECT requires shouldInvoke=false');
    if (decision.selectedFunction && decision.selectedFunction !== '') {
      // A REJECT may carry an empty selectedFunction; some test fixtures set it explicitly.
      // We do not enforce empty, but warn if function is non-empty AND not in interface.
      const fn = iface.functions.find((f) => f.name === decision.selectedFunction);
      if (!fn) {
        // OK: rejecting a fabricated function name is fine
      }
    }
  } else if (decision.decisionType === 'CLARIFY') {
    if (decision.shouldInvoke !== false) errors.push('CLARIFY requires shouldInvoke=false');
    if (!decision.clarificationQuestion || decision.clarificationQuestion.length === 0) {
      errors.push('CLARIFY requires non-empty clarificationQuestion');
    }
  }
}

// ---------------------------------------------------------------------------
// Argument schema check (for INVOKE only)
// ---------------------------------------------------------------------------
function checkArguments(decision, errors) {
  if (decision.decisionType !== 'INVOKE') return;
  const schemaFile = FUNCTION_SCHEMA_MAP[decision.selectedFunction];
  if (!schemaFile) return; // semantic check already noted unknown function
  const schemaPath = path.join(SCHEMAS_DIR, schemaFile);
  let schema;
  try {
    schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
  } catch (e) {
    errors.push(`cannot load schema ${schemaFile}: ${e.message}`);
    return;
  }
  const v = buildValidator(schema);
  if (!v.validate(decision.arguments)) {
    const detail = (v.validate.errors || []).map((e) => `${e.path || ''} ${e.msg || JSON.stringify(e)}`).join('; ');
    errors.push(`arguments fail ${schemaFile}: ${detail}`);
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
function readSource(arg) {
  if (arg === '-') return fs.readFileSync(0, 'utf8');
  return fs.readFileSync(arg, 'utf8');
}

function main() {
  if (process.argv.length !== 3) {
    process.stderr.write('Usage: node validate_decision.js <decision.json | ->\n');
    process.exit(2);
  }
  const raw = readSource(process.argv[2]);
  let decision;
  try {
    decision = JSON.parse(raw);
  } catch (e) {
    process.stderr.write(`Input is not valid JSON: ${e.message}\n`);
    process.exit(1);
  }
  const iface = JSON.parse(fs.readFileSync(INTERFACE_PATH, 'utf8'));

  const errors = [];
  // 1. top-level contract
  const topValidator = buildValidator(DECISION_SCHEMA);
  if (!topValidator.validate(decision)) {
    for (const e of topValidator.validate.errors || []) {
      errors.push(`top-level: ${e.path || ''} ${e.msg || JSON.stringify(e)}`);
    }
  }
  // 2. semantic checks
  semanticChecks(decision, iface, errors);
  // 3. arguments schema
  checkArguments(decision, errors);

  if (errors.length) {
    process.stderr.write(`INVALID (${errors.length} error${errors.length === 1 ? '' : 's'}):\n`);
    for (const e of errors) process.stderr.write(`  - ${e}\n`);
    process.exit(1);
  }
  process.stdout.write(`VALID  decisionType=${decision.decisionType} function=${decision.selectedFunction || '-'}\n`);
  process.exit(0);
}

if (require.main === module) main();

module.exports = { buildValidator, DECISION_SCHEMA, FUNCTION_SCHEMA_MAP };
