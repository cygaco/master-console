"use strict";

const VALIDATION_KEYWORDS = new Set([
  "type",
  "required",
  "properties",
  "additionalProperties",
  "patternProperties",
  "$ref",
  "const",
  "enum",
  "items",
  "minItems",
  "uniqueItems",
  "minProperties",
  "minimum",
  "maximum",
]);
const ANNOTATION_KEYWORDS = new Set(["description", "title", "$schema", "$id", "$comment", "default", "examples"]);
const CONTAINER_KEYWORDS = new Set(["definitions"]);
const TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);

class UnsupportedKeywordError extends Error {
  constructor(where, keyword) {
    super(`schema-check does not support the schema keyword "${keyword}" (at ${where || "/"}); extend scripts/lib/schema-check.js or simplify the schema`);
    this.name = "UnsupportedKeywordError";
    this.keyword = keyword;
  }
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (isPlainObject(a)) {
    if (!isPlainObject(b)) return false;
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

function typeMatches(type, v) {
  switch (type) {
    case "object": return isPlainObject(v);
    case "array": return Array.isArray(v);
    case "string": return typeof v === "string";
    case "number": return typeof v === "number" && Number.isFinite(v);
    case "integer": return typeof v === "number" && Number.isInteger(v);
    case "boolean": return typeof v === "boolean";
    case "null": return v === null;
    default: return false;
  }
}

function describe(v) {
  return v === null ? "null" : Array.isArray(v) ? "array" : typeof v;
}

function checkSchemaKeywords(node, where, root) {
  if (typeof node === "boolean") return;
  if (!isPlainObject(node)) throw new Error(`schema-check: the schema at ${where || "/"} is not an object`);
  for (const key of Object.keys(node)) {
    if (ANNOTATION_KEYWORDS.has(key) || CONTAINER_KEYWORDS.has(key)) continue;
    if (!VALIDATION_KEYWORDS.has(key)) throw new UnsupportedKeywordError(where, key);
  }
  if (node.type !== undefined) {
    const types = Array.isArray(node.type) ? node.type : [node.type];
    for (const t of types) if (!TYPES.has(t)) throw new Error(`schema-check: unknown type "${t}" at ${where || "/"}`);
  }
  if (node.required !== undefined && !(Array.isArray(node.required) && node.required.every((r) => typeof r === "string"))) {
    throw new Error(`schema-check: "required" at ${where || "/"} must be an array of strings`);
  }
  if (node.enum !== undefined && !Array.isArray(node.enum)) throw new Error(`schema-check: "enum" at ${where || "/"} must be an array`);
  if (node.$ref !== undefined) {
    const m = /^#\/definitions\/([^/]+)$/.exec(String(node.$ref));
    if (!m) throw new Error(`schema-check: only "#/definitions/<name>" references are supported (at ${where || "/"}: ${node.$ref})`);
    if (!root.definitions || !isPlainObject(root.definitions) || !Object.prototype.hasOwnProperty.call(root.definitions, m[1])) {
      throw new Error(`schema-check: reference ${node.$ref} at ${where || "/"} does not resolve`);
    }
  }
  if (node.patternProperties !== undefined) {
    if (!isPlainObject(node.patternProperties)) throw new Error(`schema-check: "patternProperties" at ${where || "/"} must be an object`);
    for (const pat of Object.keys(node.patternProperties)) {
      try {
        new RegExp(pat);
      } catch {
        throw new Error(`schema-check: patternProperties key ${JSON.stringify(pat)} at ${where || "/"} is not a valid pattern`);
      }
    }
  }
  if (node.properties !== undefined) {
    if (!isPlainObject(node.properties)) throw new Error(`schema-check: "properties" at ${where || "/"} must be an object`);
    for (const [k, sub] of Object.entries(node.properties)) checkSchemaKeywords(sub, `${where}/properties/${k}`, root);
  }
  if (node.patternProperties !== undefined) {
    for (const [k, sub] of Object.entries(node.patternProperties)) checkSchemaKeywords(sub, `${where}/patternProperties/${k}`, root);
  }
  if (node.items !== undefined) {
    if (Array.isArray(node.items)) throw new UnsupportedKeywordError(where, "items (tuple form)");
    checkSchemaKeywords(node.items, `${where}/items`, root);
  }
  if (isPlainObject(node.additionalProperties)) checkSchemaKeywords(node.additionalProperties, `${where}/additionalProperties`, root);
  else if (node.additionalProperties !== undefined && typeof node.additionalProperties !== "boolean") {
    throw new Error(`schema-check: "additionalProperties" at ${where || "/"} must be a boolean or a schema`);
  }
  if (CONTAINER_KEYWORDS.has("definitions") && node.definitions !== undefined) {
    if (!isPlainObject(node.definitions)) throw new Error(`schema-check: "definitions" at ${where || "/"} must be an object`);
    for (const [k, sub] of Object.entries(node.definitions)) checkSchemaKeywords(sub, `${where}/definitions/${k}`, root);
  }
}

function check(node, data, where, root, errors) {
  if (node === true) return;
  if (node === false) {
    errors.push(`${where || "/"}: no value is allowed here`);
    return;
  }
  const at = where || "/";
  if (node.$ref !== undefined) {
    const name = /^#\/definitions\/([^/]+)$/.exec(node.$ref)[1];
    check(root.definitions[name], data, where, root, errors);
  }
  if (node.type !== undefined) {
    const types = Array.isArray(node.type) ? node.type : [node.type];
    if (!types.some((t) => typeMatches(t, data))) {
      errors.push(`${at}: expected ${types.join(" or ")}, got ${describe(data)}`);
      return;
    }
  }
  if (node.const !== undefined && !deepEqual(node.const, data)) errors.push(`${at}: must equal ${JSON.stringify(node.const)}`);
  if (node.enum !== undefined && !node.enum.some((v) => deepEqual(v, data))) {
    errors.push(`${at}: ${JSON.stringify(data)} is not one of ${JSON.stringify(node.enum)}`);
  }
  if (typeof data === "number") {
    if (node.minimum !== undefined && data < node.minimum) errors.push(`${at}: ${data} is below the minimum ${node.minimum}`);
    if (node.maximum !== undefined && data > node.maximum) errors.push(`${at}: ${data} is above the maximum ${node.maximum}`);
  }
  if (Array.isArray(data)) {
    if (node.minItems !== undefined && data.length < node.minItems) errors.push(`${at}: needs at least ${node.minItems} item(s), has ${data.length}`);
    if (node.uniqueItems === true) {
      for (let i = 0; i < data.length; i++) {
        for (let j = 0; j < i; j++) {
          if (deepEqual(data[i], data[j])) {
            errors.push(`${at}: items ${j} and ${i} are the same value`);
            i = data.length;
            break;
          }
        }
      }
    }
    if (node.items !== undefined) data.forEach((item, i) => check(node.items, item, `${where}/${i}`, root, errors));
  }
  if (isPlainObject(data)) {
    const keys = Object.keys(data);
    if (node.minProperties !== undefined && keys.length < node.minProperties) errors.push(`${at}: needs at least ${node.minProperties} propert${node.minProperties === 1 ? "y" : "ies"}, has ${keys.length}`);
    for (const r of node.required || []) if (!Object.prototype.hasOwnProperty.call(data, r)) errors.push(`${at}: missing required "${r}"`);
    const props = node.properties || {};
    const patterns = Object.entries(node.patternProperties || {}).map(([p, sub]) => [new RegExp(p), sub]);
    for (const k of keys) {
      let matched = false;
      if (Object.prototype.hasOwnProperty.call(props, k)) {
        matched = true;
        check(props[k], data[k], `${where}/${k}`, root, errors);
      }
      for (const [re, sub] of patterns) {
        if (re.test(k)) {
          matched = true;
          check(sub, data[k], `${where}/${k}`, root, errors);
        }
      }
      if (!matched && node.additionalProperties === false) errors.push(`${at}: unexpected property "${k}"`);
      else if (!matched && isPlainObject(node.additionalProperties)) check(node.additionalProperties, data[k], `${where}/${k}`, root, errors);
    }
  }
}

function validate(schema, data) {
  if (!isPlainObject(schema)) throw new Error("schema-check: the schema must be an object");
  checkSchemaKeywords(schema, "", schema);
  const errors = [];
  check(schema, data, "", schema, errors);
  return { ok: errors.length === 0, errors };
}

module.exports = { validate, UnsupportedKeywordError, VALIDATION_KEYWORDS, ANNOTATION_KEYWORDS };
