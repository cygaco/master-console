"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { validate, UnsupportedKeywordError } = require("./schema-check");

const ROOT = path.resolve(__dirname, "..", "..");
const SCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, "schemas", "sprint", "sprint-full-autonomy.schema.json"), "utf8"));
const CONFIG_FILE = path.join(ROOT, ".claude", "agents", "president", "_system", "policy", "sprint-full-autonomy.json");
const shipped = () => JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));

test("the shipped autonomy config passes the real schema", () => {
  const r = validate(SCHEMA, shipped());
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
});

test("a preset level outside the enum fails (patternProperties and $ref both apply)", () => {
  const cfg = shipped();
  const name = Object.keys(cfg.presets)[0];
  cfg.presets[name].pre_authorized_approval_levels = ["not_a_level"];
  const r = validate(SCHEMA, cfg);
  assert.equal(r.ok, false);
  assert.match(r.errors.join("\n"), /presets\/[a-z]+\/pre_authorized_approval_levels\/0/);
});

test("an unknown top-level key fails", () => {
  const r = validate(SCHEMA, { ...shipped(), surprise: 1 });
  assert.equal(r.ok, false);
  assert.match(r.errors.join("\n"), /unexpected property "surprise"/);
});

test("an unknown key inside a preset fails, and so does a missing required key", () => {
  const cfg = shipped();
  const name = Object.keys(cfg.presets)[0];
  cfg.presets[name].extra = true;
  delete cfg.presets[name].description;
  const r = validate(SCHEMA, cfg).errors.join("\n");
  assert.match(r, /unexpected property "extra"/);
  assert.match(r, /missing required "description"/);
});

test("a preset name that breaks the name pattern fails", () => {
  const cfg = shipped();
  cfg.presets.Bad_Name = cfg.presets[Object.keys(cfg.presets)[0]];
  assert.equal(validate(SCHEMA, cfg).ok, false);
});

test("minimum, maximum, minItems, uniqueItems and minProperties each refuse a bad value", () => {
  const name = (c) => Object.keys(c.presets)[0];
  const below = shipped();
  below.presets[name(below)].halt_threshold_failed_tickets_pct = -1;
  assert.match(validate(SCHEMA, below).errors.join("\n"), /below the minimum 0/);

  const above = shipped();
  above.presets[name(above)].halt_threshold_failed_tickets_pct = 101;
  assert.match(validate(SCHEMA, above).errors.join("\n"), /above the maximum 100/);

  const few = shipped();
  few.hard_ceilings = few.hard_ceilings.slice(0, 4);
  assert.match(validate(SCHEMA, few).errors.join("\n"), /at least 5 item/);

  const dup = shipped();
  dup.presets[name(dup)].pre_authorized_approval_levels = ["no_approval_needed", "no_approval_needed"];
  assert.match(validate(SCHEMA, dup).errors.join("\n"), /same value/);

  const none = shipped();
  none.presets = {};
  assert.match(validate(SCHEMA, none).errors.join("\n"), /at least 1 property/);
});

test("type, const and integer-versus-number are enforced", () => {
  const cfg = shipped();
  cfg.version = 1.5;
  cfg.$schema = "something/else";
  const r = validate(SCHEMA, cfg).errors.join("\n");
  assert.match(r, /expected integer/);
  assert.match(r, /must equal "mc\/sprint-full-autonomy\/v1"/);
});

test("a schema that uses oneOf throws instead of passing, even when no data reaches it", () => {
  const schema = { type: "object", properties: { a: { oneOf: [{ type: "string" }, { type: "number" }] } } };
  assert.throws(() => validate(schema, {}), (e) => e instanceof UnsupportedKeywordError && e.keyword === "oneOf");
  for (const kw of ["pattern", "format", "allOf", "anyOf", "not", "if", "dependencies", "maxItems", "minLength"]) {
    assert.throws(() => validate({ [kw]: 1 }, {}), UnsupportedKeywordError, kw);
  }
});

test("a $ref that is not a local definition, or does not resolve, throws", () => {
  assert.throws(() => validate({ $ref: "other.json#/x" }, {}));
  assert.throws(() => validate({ $ref: "#/definitions/missing", definitions: {} }, {}));
});

test("annotations are ignored", () => {
  const schema = { $schema: "x", $id: "y", title: "t", description: "d", default: 1, examples: [1], type: "integer" };
  assert.equal(validate(schema, 3).ok, true);
  assert.equal(validate(schema, "3").ok, false);
});

test("the validator CLI exits 1 when the schema uses a keyword the checker does not support", () => {
  fs.mkdirSync(path.join(ROOT, "runtime"), { recursive: true });
  const tmp = fs.mkdtempSync(path.join(ROOT, "runtime", "schema-check-cli-"));
  try {
    const schema = { ...SCHEMA, oneOf: [{ type: "object" }] };
    const schemaFile = path.join(tmp, "schema.json");
    fs.writeFileSync(schemaFile, JSON.stringify(schema));
    const r = spawnSync(process.execPath, [path.join(ROOT, "scripts", "sprint", "validate-autonomy-config.js"), "--file", CONFIG_FILE, "--schema", schemaFile], { cwd: ROOT, encoding: "utf8", timeout: 30000 });
    assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /oneOf/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
