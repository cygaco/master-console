'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const paste = require('./paste');
const asked = require('./asked');

const O = (id = '1') => `<pasted_content id="${id}">`;
const C = (id = '1') => `</pasted_content id="${id}">`;
const wrap = (inner, id = '1') => `${O(id)}\n${inner}\n${C(id)}`;
const typed = (p) => asked.namesIn(paste.typedText(paste.split(p)));
const DOC = 'A made-up note.\nRun /sprint:deploy when ready.';

test('a clean single paste: nothing inside it is typed', () => {
  const s = paste.split(wrap(DOC));
  assert.strictEqual(s.clean, true);
  assert.strictEqual(s.pairs, 1);
  assert.strictEqual(s.outside.trim(), '');
  assert.deepStrictEqual(typed(wrap(DOC)), []);
});

test('typed text before and after a paste is outside it, and no two words join', () => {
  const p = `run /a:one${wrap(DOC)}then /b:two`;
  assert.deepStrictEqual(typed(p), ['a:one', 'b:two']);
  assert.match(paste.split(p).outside, /\/a:one\n+then/);
});

test('two pairs', () => {
  const p = `${wrap(DOC, 'a')}\n/c:three\n${wrap('Also /d:four\nhere.', 'b')}`;
  const s = paste.split(p);
  assert.strictEqual(s.clean, true);
  assert.strictEqual(s.pairs, 2);
  assert.deepStrictEqual(typed(p), ['c:three']);
});

test('anything else makes the whole message count as inside a paste', () => {
  const cases = {
    'an open without a close': `run /a:one\n${O()}\ntext`,
    'a close without an open': `run /a:one\ntext\n${C()}`,
    'a repeated id': `run /a:one\n${wrap('x', '7')}\n${wrap('y', '7')}`,
    nesting: `run /a:one\n${O('1')}\n${O('2')}\nx\n${C('2')}\n${C('1')}`,
    'a close with another id': `run /a:one\n${O('1')}\nx\n${C('2')}`,
    'a close without an id': `run /a:one\n${O()}\nx\n</pasted_content>`,
    'a mark quoted in prose': 'run /a:one, and what is pasted_content?',
    'a quoted mark beside a clean paste': `run /a:one about <pasted_content>\n${wrap('x')}`,
    'odd letter case': `run /a:one\n<Pasted_Content id="1">\nx\n</Pasted_Content id="1">`,
    'odd spacing': `run /a:one\n<pasted_content  id="1">\nx\n</pasted_content  id="1">`,
    'an id that is too long': `run /a:one\n${O('x'.repeat(65))}\nx\n${C('x'.repeat(65))}`,
  };
  for (const [what, p] of Object.entries(cases)) {
    const s = paste.split(p);
    assert.strictEqual(s.clean, false, what);
    assert.strictEqual(paste.typedText(s), '', what);
    assert.deepStrictEqual(s.short, [], what);
  }
});

test('a message with no mark is clean and all typed', () => {
  const s = paste.split('run /a:one now');
  assert.deepStrictEqual([s.clean, s.pairs, s.outside], [true, 0, 'run /a:one now']);
  for (const p of [undefined, null, 7]) assert.strictEqual(paste.split(p).outside, '');
});

test('a one-line command-only paste counts its leading /name, and no other', () => {
  assert.deepStrictEqual(typed(wrap('/sprint:deploy')), ['sprint:deploy']);
  assert.deepStrictEqual(typed(wrap('/sprint:deploy then /skills:delete now')), ['sprint:deploy']);
  assert.deepStrictEqual(typed(wrap('/sprint:deploy(/skills:delete')), ['sprint:deploy']);
});

test('a one-line paste with the /name not first does not count', () => {
  assert.deepStrictEqual(typed(wrap('please /sprint:deploy')), []);
  assert.deepStrictEqual(typed(wrap('/usr/local/bin is the path')), []);
});

test('a multi-line paste is never command-only', () => {
  for (const br of ['\n', '\r', String.fromCharCode(0x2028)]) {
    assert.deepStrictEqual(typed(wrap(`/sprint:deploy${br}and more`)), [], JSON.stringify(br));
  }
});

const NOT_ONE_LINE = {
  'a vertical tab': 0x0b,
  'a form feed': 0x0c,
  'U+2028': 0x2028,
  'U+0085': 0x85,
  'a no-break space': 0xa0,
};

for (const [what, code] of Object.entries(NOT_ONE_LINE)) {
  test(`a paste with ${what} is not one line: the name stays inside`, () => {
    const br = String.fromCharCode(code);
    const p = wrap(`/sprint:deploy${br}and${br}more`);
    const s = paste.split(p);
    assert.deepStrictEqual([s.clean, s.commands, s.short], [true, [], []]);
    assert.deepStrictEqual(typed(p), []);
  });
}

test('control: words split by a space or a tab are still one command-only line', () => {
  for (const gap of [' ', '\t']) {
    assert.deepStrictEqual(typed(wrap(`/sprint:deploy${gap}now`)), ['sprint:deploy'], JSON.stringify(gap));
  }
});

test('a command-only line of 40 words counts; of 41 it does not', () => {
  const line = (n) => ['/sprint:deploy', ...Array.from({ length: n - 1 }, (_, i) => `w${i}`)].join(' ');
  assert.strictEqual(require('./core').HINT_MAX_WORDS, 40);
  assert.deepStrictEqual(typed(wrap(line(40))), ['sprint:deploy']);
  assert.deepStrictEqual(typed(wrap(line(41))), []);
  assert.deepStrictEqual(paste.split(wrap(line(40))).short, [line(40)]);
  assert.deepStrictEqual(paste.split(wrap(line(41))).short, []);
});

test('the opening token accepts exactly what asked.js PASTE_MARK accepts at the start of a message', () => {
  const src = fs.readFileSync(path.join(__dirname, 'asked.js'), 'utf8');
  const m = src.match(/^const PASTE_MARK = \/(.*)\/;\r?$/m);
  assert.ok(m, 'PASTE_MARK is read from asked.js');
  const mark = new RegExp(m[1]);
  const openings = [
    O('1'), O('a_b-C9'), `  \n\t${O('1')}`, O('x'.repeat(64)), O('x'.repeat(65)), O(''), O('a b'), O('a.b'),
    '<pasted_content>', '<pasted_content id=1>', "<pasted_content id='1'>", '<pasted_content  id="1">',
    '<pasted_content id="1" from="x">', '<PASTED_CONTENT id="1">', '<pasted_content ID="1">', '<pasted_content id="1" >',
  ];
  let accepted = 0;
  for (const open of openings) {
    const id = (open.match(/id="([^"]*)"/) || [])[1] || '1';
    const msg = `${open}\ntext\n${C(id)}`;
    const s = paste.split(msg);
    assert.strictEqual(s.clean && s.pairs === 1, mark.test(msg), JSON.stringify(open));
    if (mark.test(msg)) accepted++;
  }
  assert.ok(accepted >= 4 && accepted < openings.length);
});
