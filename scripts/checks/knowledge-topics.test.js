#!/usr/bin/env node
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const TABLE = '_knowledge/topics.json';
const abs = (rel) => path.join(ROOT, ...rel.split('/'));
const json = (rel) => JSON.parse(fs.readFileSync(abs(rel), 'utf8'));

const domains = () => json('_knowledge/registry.json').domains.map((d) => d.domain);
const guides = () => json('_guides/registry.json').guides;
const topics = () => json(TABLE).topics;

const LEGAL_TRIGGERS = [
  'collecting personal data',
  "minors (children's data or age)",
  'subscriptions and recurring billing',
  'AI disclosure',
];

test('the table parses and carries the schema', () => {
  const table = json(TABLE);
  assert.equal(table.schema, 'mc/knowledge-topics/v1');
  assert.ok(Array.isArray(table.topics) && table.topics.length > 0, 'topics is a non-empty list');
});

test('every topic has a name, signals, a known area and existing guides', () => {
  const areas = new Set(domains());
  const byId = new Map(guides().map((g) => [g.guide, g]));
  const names = new Set();
  for (const t of topics()) {
    assert.ok(typeof t.topic === 'string' && t.topic.trim(), 'a topic needs a name');
    assert.ok(!names.has(t.topic), `topic listed twice: ${t.topic}`);
    names.add(t.topic);

    assert.ok(Array.isArray(t.signals) && t.signals.length >= 1 && t.signals.length <= 12, `${t.topic}: 1-12 signals`);
    for (const s of t.signals) {
      assert.ok(typeof s === 'string' && s.trim() === s && s, `${t.topic}: empty or padded signal`);
      assert.equal(s, s.toLowerCase(), `${t.topic}: signal is not lower-case: ${s}`);
    }

    assert.ok(t.area === null || areas.has(t.area), `${t.topic}: unknown area ${t.area}`);
    if (t.area !== null) assert.ok(fs.existsSync(abs(`_knowledge/${t.area}/README.md`)), `${t.topic}: ${t.area} has no README.md`);

    assert.ok(Array.isArray(t.guides), `${t.topic}: guides is a list`);
    for (const id of t.guides) {
      assert.ok(byId.has(id), `${t.topic}: unknown guide ${id}`);
      assert.ok(fs.existsSync(abs(byId.get(id).file)), `${t.topic}: guide file missing for ${id}`);
    }

    assert.ok(Array.isArray(t.person_steps) && t.person_steps.length <= 3, `${t.topic}: 0-3 person steps`);
    for (const step of t.person_steps) assert.ok(typeof step === 'string' && step.trim(), `${t.topic}: empty person step`);
  }
});

test('every knowledge area and every guide is in at least one topic', () => {
  const areas = new Set(topics().map((t) => t.area));
  const named = new Set(topics().flatMap((t) => t.guides));
  assert.deepEqual(domains().filter((d) => !areas.has(d)), [], 'areas in no topic');
  assert.deepEqual(guides().map((g) => g.guide).filter((id) => !named.has(id)), [], 'guides in no topic');
});

test('each legal trigger has its own topic in the compliance area', () => {
  for (const name of LEGAL_TRIGGERS) {
    const t = topics().find((x) => x.topic === name);
    assert.ok(t, `no topic: ${name}`);
    assert.equal(t.area, 'compliance', `${name}: area`);
  }
});

test('no signal is in two topics', () => {
  const owner = new Map();
  for (const t of topics()) {
    for (const s of t.signals) {
      assert.ok(!owner.has(s), `signal "${s}" is in "${owner.get(s)}" and "${t.topic}"`);
      owner.set(s, t.topic);
    }
  }
});

test('no person step claims a product is cleared', () => {
  const claim = /compliant|legal to|allowed|guarantee/i;
  for (const t of topics()) {
    for (const step of t.person_steps) assert.doesNotMatch(step, claim, `${t.topic}: ${step}`);
  }
});

test('the paths the vibe brief reads are on the public allowlist', (t) => {
  const list = ['scripts/public-repo/allowlist.txt', 'ci/public-allowlist.txt'].find((rel) => fs.existsSync(abs(rel)));
  if (!list) return t.diagnostic('no publish allowlist in this tree');
  const listed = new Set(fs.readFileSync(abs(list), 'utf8').split(/\r?\n/));
  const need = [TABLE, ...new Set(topics().filter((x) => x.area !== null).map((x) => `_knowledge/${x.area}/README.md`))];
  assert.deepEqual(need.filter((p) => !listed.has(p)), [], `missing from ${list}`);
});
