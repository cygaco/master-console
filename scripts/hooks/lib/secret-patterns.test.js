#!/usr/bin/env node
"use strict";

const assert = require("assert");
const test = require("node:test");

const load = () => require("./secret-patterns");
const R = (c, n) => c.repeat(n);
const MARK = "[redacted]";

const SAMPLES = [
  ["API key (sk-/pk- prefix)", "sk" + "-" + R("a", 24)],
  ["Anthropic API key assignment", "ANTHROPIC_API_KEY" + "=" + "sk" + "-" + R("b", 6)],
  ["Bright Data API key assignment", "BRIGHTDATA_API_KEY" + "=" + R("c", 16)],
  ["Upstash token assignment", "UPSTASH_REDIS_REST_TOKEN" + "=" + R("d", 16)],
  ["Private key", "-----BEGIN " + "PRIVATE KEY-----"],
  ["Hardcoded password", "pass" + "word" + " = " + '"' + R("e", 12) + '"'],
  ["JWT token", "ey" + "J" + R("f", 24) + "." + R("g", 24)],
  ["GitHub personal access token", "gh" + "p_" + R("h", 36)],
  ["GitHub OAuth token", "gh" + "o_" + R("i", 36)],
  ["GitHub user-to-server token", "gh" + "u_" + R("j", 36)],
  ["Stripe secret key assignment", "STRIPE_SECRET_KEY" + "=" + "sk" + "_" + R("k", 20)],
  ["Stripe webhook secret assignment", "STRIPE_WEBHOOK_SECRET" + "=" + "wh" + "sec_" + R("m", 20)],
  ["JWT secret assignment", "JWT_SECRET" + "=" + R("n", 20)],
  ["Google OAuth client secret", "GOOGLE_CLIENT_SECRET" + "=" + R("q", 20)],
  ["LinkedIn OAuth client secret", "LINKEDIN_CLIENT_SECRET" + "=" + R("r", 20)],
];

test("the list is frozen and holds the 15 patterns in order", () => {
  const { SECRET_PATTERNS } = load();
  assert.ok(Object.isFrozen(SECRET_PATTERNS));
  assert.ok(SECRET_PATTERNS.every((p) => Object.isFrozen(p) && p.pattern instanceof RegExp));
  assert.deepStrictEqual(SECRET_PATTERNS.map((p) => p.name), SAMPLES.map(([name]) => name));
});

SAMPLES.forEach(([name, sample], i) => {
  test(`redacts a match of: ${name}`, () => {
    const { SECRET_PATTERNS, redactSecrets } = load();
    assert.ok(SECRET_PATTERNS[i].pattern.test(sample), "the sample must match its own pattern");
    assert.deepStrictEqual(redactSecrets("before " + sample), { text: `before ${MARK}`, count: 1 });
  });
});

test("a Stripe assignment is redacted whole, not just up to the third character of the key", () => {
  const { redactSecrets } = load();
  const token = "STRIPE_SECRET_KEY" + "=" + "sk" + "_live_" + R("Z", 24);
  assert.deepStrictEqual(redactSecrets(`use ${token} now`), { text: `use ${MARK} now`, count: 1 });
});

test("a match in the middle of a token takes the token's head and tail", () => {
  const { redactSecrets } = load();
  const key = "sk" + "-" + R("a", 24);
  assert.deepStrictEqual(redactSecrets(`see\thttps://x.test/?k=${key}&z=1\ttail`), { text: `see\t${MARK}\ttail`, count: 1 });
});

test("overlapping matches are one marker; separate ones are counted", () => {
  const { redactSecrets } = load();
  const both = "ANTHROPIC_API_KEY" + "=" + "sk" + "-" + R("a", 30);
  assert.deepStrictEqual(redactSecrets(`a ${both} b`), { text: `a ${MARK} b`, count: 1 });
  const one = "sk" + "-" + R("a", 24);
  const two = "gh" + "p_" + R("h", 36);
  assert.deepStrictEqual(redactSecrets(`${one} mid ${two}\n${one}`), { text: `${MARK} mid ${MARK}\n${MARK}`, count: 3 });
});

const begin = (kind) => "-----BEGIN " + kind + "PRIVATE KEY-----";
const end = (kind) => "-----END " + kind + "PRIVATE KEY-----";

test("a private key block is one marker and the text after its END line stays", () => {
  const { redactSecrets } = load();
  for (const kind of ["", "RSA ", "EC "]) {
    const text = ["keep", begin(kind), R("A", 40), R("B", 40), end(kind), "after"].join("\n");
    assert.deepStrictEqual(redactSecrets(text), { text: `keep\n${MARK}\nafter`, count: 1 }, kind);
  }
});

test("a private key with no matching END line is redacted to the end of the text", () => {
  const { redactSecrets } = load();
  for (const tail of [[], [end("EC "), "after"]]) {
    const text = ["keep", begin("RSA "), R("A", 40), ...tail].join("\n");
    assert.deepStrictEqual(redactSecrets(text), { text: `keep\n${MARK}`, count: 1 });
  }
});

test("text without secrets comes back identical", () => {
  const { redactSecrets } = load();
  for (const text of ["", "change the pass-word screen\n\nand the sk" + "-short id  ", "JWT_SECRET is unset"]) {
    assert.deepStrictEqual(redactSecrets(text), { text, count: 0 });
  }
});

test("non-string input throws", () => {
  const { redactSecrets } = load();
  for (const bad of [undefined, null, 5, {}, ["x"]]) assert.throws(() => redactSecrets(bad), TypeError);
});

test("a second call on the same text gives the same answer and changes nothing more", () => {
  const { redactSecrets } = load();
  const text = "one " + "sk" + "-" + R("a", 24);
  const first = redactSecrets(text);
  assert.deepStrictEqual(redactSecrets(text), first);
  assert.deepStrictEqual(redactSecrets(first.text), { text: first.text, count: 0 });
});

const OPEN_ENDED = ["JWT", "GOOGLE_CLIENT", "LINKEDIN_CLIENT"].map((head) => head + "_SECRET");
const EQ = "=";
const VALUE = R("v", 16);

for (const name of OPEN_ENDED) {
  test(`${name}: an unquoted value takes its own token and leaves the prose on its line`, () => {
    const { redactSecrets } = load();
    const text = `note ${name}${EQ}${VALUE} then rename the button and run the tests`;
    assert.deepStrictEqual(redactSecrets(text), { text: `note ${MARK} then rename the button and run the tests`, count: 1 });
  });

  test(`${name}: an unquoted value leaves the next lines`, () => {
    const { redactSecrets } = load();
    const text = `${name}${EQ}${VALUE}\nthen rename the button\nand run the tests`;
    assert.deepStrictEqual(redactSecrets(text), { text: `${MARK}\nthen rename the button\nand run the tests`, count: 1 });
  });

  test(`${name}: a value under 10 characters takes its own token only`, () => {
    const { redactSecrets } = load();
    const text = `${name}${EQ}abc then rename the button\nand run the tests`;
    assert.deepStrictEqual(redactSecrets(text), { text: `${MARK} then rename the button\nand run the tests`, count: 1 });
  });

  test(`${name}: a later assignment inside the same detector match is redacted too`, () => {
    const { redactSecrets } = load();
    const one = name + EQ + VALUE;
    assert.deepStrictEqual(redactSecrets(`${one}\n${one} keep\n${one}`), { text: `${MARK}\n${MARK} keep\n${MARK}`, count: 3 });
    assert.deepStrictEqual(redactSecrets(`${one},${name}${EQ} ${VALUE} keep`), { text: `${MARK} keep`, count: 1 });
  });

  test(`${name}: a value on the following line is redacted there, within that line`, () => {
    const { redactSecrets } = load();
    const text = `${name} ${EQ}\n${VALUE}\nkeep these words`;
    assert.deepStrictEqual(redactSecrets(text), { text: `${name} ${EQ}\n${MARK}\nkeep these words`, count: 1 });
  });
}

const PW = "pass" + "word";

test("a quoted value holding the other quote character and a space is redacted to its closing quote", () => {
  const { redactSecrets } = load();
  for (const [q, other] of [['"', "'"], ["'", '"']]) {
    const text = `${PW} ${EQ} ${q}abcdefgh${other}ij klmnop${q} and then ship`;
    assert.deepStrictEqual(redactSecrets(text), { text: `${MARK} and then ship`, count: 1 }, q);
  }
});

test("an escaped quote does not close a quoted value", () => {
  const { redactSecrets } = load();
  const text = `${PW}${EQ}"abcdefgh\\"ij klmnop" and then ship`;
  assert.deepStrictEqual(redactSecrets(text), { text: `${MARK} and then ship`, count: 1 });
});

test("a quoted value with no closing quote on its line ends with the line", () => {
  const { redactSecrets } = load();
  const text = `JWT_SECRET${EQ}"abcdefgh ijklmnop\r\nkeep these words`;
  assert.deepStrictEqual(redactSecrets(text), { text: `${MARK}\r\nkeep these words`, count: 1 });
});

test("only a whole END line closes a private key block", () => {
  const { redactSecrets } = load();
  for (const eol of ["\n", "\r\n"]) {
    const body = [begin(""), R("A", 20) + " " + end("") + " " + R("A", 20), end("") + "x", R("B", 40)];
    const closed = ["keep", ...body, end(""), "after"].join(eol);
    assert.deepStrictEqual(redactSecrets(closed), { text: ["keep", MARK, "after"].join(eol), count: 1 });
    const last = ["keep", ...body, end("")].join(eol);
    assert.deepStrictEqual(redactSecrets(last), { text: ["keep", MARK].join(eol), count: 1 });
    const open = ["keep", ...body, "after"].join(eol);
    assert.deepStrictEqual(redactSecrets(open), { text: ["keep", MARK].join(eol), count: 1 });
  }
});

const LIMIT = 262144;

test("text over the size limit is cut at a whitespace and marked truncated", () => {
  const { redactSecrets } = load();
  const head = "word ".repeat(52428);
  const long = head + "sk" + "-" + R("a", 40) + " tail";
  assert.deepStrictEqual(redactSecrets(long), { text: head.slice(0, -1), count: 0, truncated: true });
  const exact = R("a ", LIMIT / 2);
  assert.deepStrictEqual(redactSecrets(exact), { text: exact, count: 0 });
});

test("text over the size limit with no whitespace in reach is replaced", () => {
  const { redactSecrets } = load();
  assert.deepStrictEqual(redactSecrets(R("a", LIMIT + 10)), { text: MARK, count: 1, truncated: true });
});

test("many assignments in one long run are redacted in good time", () => {
  const { redactSecrets } = load();
  const long = ("JWT_SECRET" + EQ).repeat(20000);
  const started = Date.now();
  assert.deepStrictEqual(redactSecrets(long), { text: MARK, count: 1 });
  assert.ok(Date.now() - started < 5000);
});

test("a bare token before a colon or equals sign is still redacted itself", () => {
  const { redactSecrets } = load();
  const token = "gh" + "p_" + R("h", 36);
  for (const sign of [":", " =", "="]) {
    const { text } = redactSecrets(`${token}${sign}\nrotate it`);
    assert.strictEqual(text, `${MARK}${sign === " =" ? " =" : ""}\nrotate it`, sign);
  }
});

SAMPLES.forEach(([name, sample]) => {
  test(`matchesAny and countMatches see a match of: ${name}`, () => {
    const { matchesAny, countMatches } = load();
    assert.strictEqual(matchesAny("before " + sample), true);
    assert.strictEqual(matchesAny("before " + sample), true);
    assert.strictEqual(countMatches("before " + sample), 1);
    assert.strictEqual(countMatches("before " + sample), 1);
  });
});

test("matchesAny is false and countMatches 0 for text without secrets", () => {
  const { matchesAny, countMatches } = load();
  for (const text of ["", "change the pass-word screen\n\nand the sk" + "-short id  ", "JWT_SECRET is unset"]) {
    assert.strictEqual(matchesAny(text), false);
    assert.strictEqual(countMatches(text), 0);
  }
});

test("countMatches counts overlapping matches once and separate ones each", () => {
  const { countMatches } = load();
  const both = "ANTHROPIC_API_KEY" + "=" + "sk" + "-" + R("a", 30);
  assert.strictEqual(countMatches(`a ${both} b`), 1);
  const one = "sk" + "-" + R("a", 24);
  const two = "gh" + "p_" + R("h", 36);
  assert.strictEqual(countMatches(`${one} mid ${two}\n${one}`), 3);
});

test("matchesAny and countMatches throw on non-string input", () => {
  const { matchesAny, countMatches } = load();
  for (const bad of [undefined, null, 5, {}, ["x"]]) {
    assert.throws(() => matchesAny(bad), TypeError);
    assert.throws(() => countMatches(bad), TypeError);
  }
});
