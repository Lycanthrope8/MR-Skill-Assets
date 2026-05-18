#!/usr/bin/env node
/*
 * hash_intent.js
 *
 * Local-only canonicalization + SHA-256 utility for the spatial-governance-skill.
 *
 * Produces the hashes that will eventually be recorded on-chain by the
 * skill-audit-registry chaincode:
 *
 *   intentHash    = sha256(canon(userText))
 *   contextHash   = sha256(canon(groundingContext))
 *   argumentHash  = sha256(canon(arguments))
 *   manifestHash  = sha256(canon(manifest.json minus its own "manifestHash"))
 *
 * Canonicalization:
 *   - Strings: trimmed, NFC-normalized, lowercased ONLY when --lowercase is set
 *     (default: preserve case; lowercase is for normalizing user text only).
 *   - Objects: keys sorted lexicographically; recursively canonicalized.
 *   - Arrays: order preserved.
 *   - No whitespace, no indentation, UTF-8.
 *
 * No network, no LLM, no Fabric, no Unity. Pure Node `crypto` only.
 *
 * Usage:
 *   echo "Register this anchor" | node hash_intent.js --text
 *   echo '{"orgMsp":"Org1MSP","focusedAssetId":"TAG_017"}' | node hash_intent.js --json
 *   node hash_intent.js --manifest ../manifest.json
 *
 * Flags:
 *   --text         hash a single string read from stdin (intent hashing)
 *   --json         hash a JSON object/array read from stdin (context/args)
 *   --manifest F   hash a manifest file, ignoring its existing "manifestHash"
 *   --lowercase    lowercase strings before hashing (--text only)
 *
 * Output:
 *   sha256:<64-hex>\n on stdout, exit 0
 *   any error on stderr, exit 1
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');

function nfc(s) {
  return typeof s.normalize === 'function' ? s.normalize('NFC') : s;
}

function canonicalize(value, { lowercase = false } = {}) {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('non-finite number cannot be canonicalized');
    return JSON.stringify(value);
  }
  if (typeof value === 'string') {
    let s = nfc(value.trim());
    if (lowercase) s = s.toLowerCase();
    return JSON.stringify(s);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalize(v, { lowercase })).join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    const body = keys.map((k) => `${JSON.stringify(k)}:${canonicalize(value[k], { lowercase })}`).join(',');
    return `{${body}}`;
  }
  throw new Error(`unsupported type: ${typeof value}`);
}

function sha256Hex(input) {
  return `sha256:${crypto.createHash('sha256').update(input, 'utf8').digest('hex')}`;
}

function readStdin() {
  return fs.readFileSync(0, 'utf8');
}

function usage(code) {
  process.stderr.write(
    'Usage:\n' +
    '  echo "<text>"   | node hash_intent.js --text [--lowercase]\n' +
    '  echo \'<json>\' | node hash_intent.js --json\n' +
    '  node hash_intent.js --manifest <file.json>\n'
  );
  process.exit(code);
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) usage(2);
  const mode = args[0];

  try {
    if (mode === '--text') {
      const lowercase = args.includes('--lowercase');
      const text = readStdin();
      process.stdout.write(`${sha256Hex(canonicalize(text, { lowercase }))}\n`);
      return;
    }
    if (mode === '--json') {
      const raw = readStdin();
      const obj = JSON.parse(raw);
      process.stdout.write(`${sha256Hex(canonicalize(obj))}\n`);
      return;
    }
    if (mode === '--manifest') {
      const file = args[1];
      if (!file) usage(2);
      const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
      // Strip a previously-stored manifestHash, if any, so the hash is self-describing.
      delete obj.manifestHash;
      process.stdout.write(`${sha256Hex(canonicalize(obj))}\n`);
      return;
    }
    usage(2);
  } catch (e) {
    process.stderr.write(`error: ${e.message}\n`);
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = { canonicalize, sha256Hex };
