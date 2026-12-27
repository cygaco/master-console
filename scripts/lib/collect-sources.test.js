"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");
const { EventEmitter } = require("events");
const { Readable } = require("stream");
const zlib = require("zlib");
const dns = require("dns");
const https = require("https");
const { main, createFetcher, createTransport, parseRobots, robotsAllows, screen, CAPS, UNSERVED_DEMAND_PHRASES, USER_AGENT, OUTPUT, API_HOSTS, REFUSED_RANGES } = require("./collect-sources");

const ZERO_WIDTH = String.fromCharCode(0x200b);
const temps = [];
test.after(() => temps.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function temp() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "collect-")));
  temps.push(dir);
  return dir;
}
function repo(ignore = "*\n") {
  const dir = temp();
  const env = { ...process.env };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[name];
  execFileSync("git", ["init", "-q", dir], { cwd: path.dirname(process.execPath), env, stdio: "ignore" });
  if (ignore) fs.writeFileSync(path.join(dir, ".gitignore"), ignore);
  return dir;
}
function fakeClock() {
  let t = 0;
  return { now: () => t, sleep: async (ms) => void (t += ms), date: () => new Date("2030-01-02T03:04:05Z") };
}
const reply = (body, status = 200, headers) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });

const PUBLIC = Object.freeze({ address: "203.0.113.10", family: 4 });

function network(routes = () => undefined, clock = fakeClock(), resolve = () => [PUBLIC]) {
  const calls = [];
  const lookups = [];
  const lookup = async (host) => {
    lookups.push(host);
    return resolve(host);
  };
  const fetch = async (href, options) => {
    const url = new URL(href);
    calls.push({ url, options, at: clock.now() });
    const answer = await routes(url, options);
    if (answer) return answer;
    if (url.pathname === "/robots.txt") return reply("", 404);
    if (url.hostname === "hn.algolia.com") return reply({ hits: [] });
    if (url.hostname === "api.github.com") return reply({ items: [] });
    if (url.hostname === "api.search.brave.com") return reply({ type: "search" });
    if (url.hostname === "api.stackexchange.com") return reply({ items: [] });
    return reply("", 404);
  };
  return { calls, fetch, lookup, lookups, clock };
}

async function collect(args, { net = network(), env = {}, folder = repo(), timeoutMs } = {}) {
  let stdout = "";
  let stderr = "";
  const code = await main(["--run", folder, "--topic", "label printing", ...args], {
    fetch: net.fetch,
    lookup: net.lookup,
    clock: net.clock,
    env,
    timeoutMs,
    out: (s) => (stdout += s),
    err: (s) => (stderr += s),
  });
  const file = path.join(folder, OUTPUT);
  const raw = code === 0 ? fs.readFileSync(file, "utf8") : "";
  return { code, stdout, stderr, folder, raw, result: raw ? JSON.parse(raw) : null, calls: net.calls };
}
const tally = (run, channel) => run.result.tallies.find((t) => t.channel === channel);
const hits = (n) => ({ hits: Array.from({ length: n }, (_, i) => ({ objectID: String(1000 + i), comment_text: `synthetic comment ${i}` })) });
const hnRoute = (answer) => (url) => (url.hostname === "hn.algolia.com" && url.pathname !== "/robots.txt" ? answer(url) : undefined);

test("output: the shape, the user agent, excerpts on one line with control characters removed, at most 2000 characters", async () => {
  const text = `<p>first\nsecond${ZERO_WIDTH} &amp; third${String.fromCharCode(7)}</p>${"x".repeat(5000)}`;
  const net = network(hnRoute(() => reply({ hits: [{ objectID: "7", comment_text: text }] })));
  const run = await collect(["--source", "hn"], { net });
  assert.equal(run.code, 0);
  assert.deepEqual(Object.keys(run.result), ["type", "version", "topic", "collected_at", "user_agent", "caps", "items", "tallies"]);
  const [item] = run.result.items;
  assert.deepEqual(Object.keys(item), ["id", "channel", "url", "retrieved", "excerpt", "rating_bucket", "sampling_group", "verification_status"]);
  assert.equal(item.id, "C1");
  assert.equal(item.retrieved, "2030-01-02");
  assert.ok(item.excerpt.startsWith("first second & third xxx"));
  assert.equal([...item.excerpt].length, 2000);
  assert.doesNotMatch(item.excerpt, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  assert.deepEqual(JSON.parse(run.stdout), run.result.tallies);
  assert.equal(USER_AGENT, "research-collector/1.0");
});

test("requests are GET only, with a generic user agent, no cookie and no authorization header", async () => {
  const net = network();
  await collect(["--source", "hn,github,search,rss", "--feed", "https://feeds.example/a.xml"], { net, env: { BRAVE_SEARCH_API_KEY: "k-123" } });
  assert.ok(net.calls.length > 5);
  for (const { url, options } of net.calls) {
    assert.equal(options.method, "GET");
    assert.equal(options.body, undefined);
    assert.equal(options.redirect, "manual");
    assert.equal(options.credentials, "omit");
    assert.equal(options.headers["user-agent"], USER_AGENT);
    const names = Object.keys(options.headers).filter((n) => !["user-agent", "accept"].includes(n));
    const searchRequest = url.hostname === "api.search.brave.com" && url.pathname !== "/robots.txt";
    assert.deepEqual(names, searchRequest ? ["x-subscription-token"] : []);
  }
});

test("per host: at least 1000 ms between requests, robots.txt included; no wait across hosts", async () => {
  const net = network();
  await collect(["--source", "hn,github", "--query", "one", "--query", "two"], { net });
  const at = (host) => net.calls.filter((c) => c.url.hostname === host).map((c) => c.at);
  assert.deepEqual(at("hn.algolia.com"), [0, 1000, 2000, 3000]);
  assert.equal(at("api.github.com")[0], 3000);
  for (const host of ["hn.algolia.com", "api.github.com"]) at(host).slice(1).forEach((t, i) => assert.ok(t - at(host)[i] >= 1000));
});

test("a sleep that wakes early does not shorten the gap", async () => {
  let t = 0;
  const clock = { now: () => t, sleep: async (ms) => void (t += Math.max(1, ms - 1)), date: () => new Date(0) };
  const net = network(undefined, clock);
  const fetcher = createFetcher({ fetch: net.fetch, lookup: net.lookup, clock });
  await fetcher.get("https://forum.example/a");
  assert.ok(net.calls[1].at - net.calls[0].at >= 1000);
});

test("robots.txt: allowed and disallowed paths are obeyed and the file is read once per run", async () => {
  const net = network((url) => (url.pathname === "/robots.txt" ? reply("User-agent: *\nDisallow: /private\nAllow: /private/ok\n") : reply("body")));
  const fetcher = createFetcher({ fetch: net.fetch, lookup: net.lookup, clock: net.clock });
  assert.deepEqual(await fetcher.get("https://forum.example/private/x"), { reason: "robots_disallowed" });
  assert.deepEqual(await fetcher.get("https://forum.example/private/ok"), { text: "body" });
  assert.deepEqual(await fetcher.get("https://forum.example/open"), { text: "body" });
  assert.deepEqual(net.calls.map((c) => c.url.pathname), ["/robots.txt", "/private/ok", "/open"]);
});

test("robots.txt rules: wildcards, end anchor, a group for this client, percent escapes", () => {
  const allows = (text, p) => robotsAllows(parseRobots(text).rules, new URL(`https://h.example${p}`));
  assert.equal(allows("User-agent: *\nDisallow: /*/rss/*", "/us/rss/reviews"), false);
  assert.equal(allows("User-agent: *\nDisallow: /*.json$", "/a.json"), false);
  assert.equal(allows("User-agent: *\nDisallow: /*.json$", "/a.json?x=1"), true);
  assert.equal(allows("User-agent: *\nDisallow: /search", "/search.json?q=a"), false);
  assert.equal(allows("User-agent: *\nDisallow: /search", "/%73earch"), false);
  assert.equal(allows("User-agent: *\nDisallow: /\n\nUser-agent: research-collector\nDisallow: /x", "/y"), true);
  assert.equal(allows("User-agent: other\nDisallow: /", "/y"), true);
});

for (const [name, answer, allowed] of [
  ["404 means allowed", () => reply("", 404), true],
  ["400 means not allowed", () => reply("", 400), false],
  ["403 means not allowed", () => reply("", 403), false],
  ["429 means not allowed", () => reply("", 429), false],
  ["500 means not allowed", () => reply("", 500), false],
  ["a redirect means not allowed", () => reply("", 301, { location: "https://other.example/robots.txt" }), false],
  ["no answer means not allowed", () => Promise.reject(new TypeError("fetch failed")), false],
]) {
  test(`robots.txt: ${name}`, async () => {
    const net = network((url) => (url.pathname === "/robots.txt" ? answer() : url.hostname === "hn.algolia.com" ? reply(hits(1)) : undefined));
    const run = await collect(["--source", "hn"], { net });
    assert.equal(tally(run, "hn").read, allowed ? 1 : 0);
    assert.equal(net.calls.length, allowed ? 2 : 1);
    if (!allowed) assert.deepEqual(tally(run, "hn"), { channel: "hn", attempted: 1, read: 0, unread: 1, unread_reasons: { robots_unavailable: 1 } });
  });
}

test("a crawl delay is honoured, and a very long one leaves the host unread", async () => {
  const net = network((url) => (url.pathname === "/robots.txt" ? reply(`User-agent: *\nCrawl-delay: ${url.hostname === "slow.example" ? 5 : 600}`) : reply("body")));
  const fetcher = createFetcher({ fetch: net.fetch, lookup: net.lookup, clock: net.clock });
  assert.deepEqual(await fetcher.get("https://slow.example/a"), { text: "body" });
  assert.equal(net.calls[1].at - net.calls[0].at, 5000);
  assert.deepEqual(await fetcher.get("https://slower.example/a"), { reason: "crawl_delay_too_long" });
});

test("reddit hosts are refused before any request, robots.txt included", async () => {
  const net = network();
  const fetcher = createFetcher({ fetch: net.fetch, lookup: net.lookup, clock: net.clock });
  for (const address of [
    "https://reddit.com/r/a.rss",
    "https://www.reddit.com/r/a",
    "https://old.reddit.com/r/a",
    "http://i.redd.it/a",
    "https://redd.it/abc",
    "https://REDDIT.COM./a",
    "https://%72eddit.com/a",
    "https://reddit.com:443/a",
  ]) {
    assert.deepEqual(await fetcher.get(address), { reason: "reddit_refused" }, address);
  }
  const run = await collect(["--source", "rss,discourse", "--feed", "https://www.reddit.com/.rss", "--site", "old.reddit.com"], { net });
  assert.equal(tally(run, "rss").unread_reasons.reddit_refused, 1);
  assert.equal(tally(run, "discourse").unread_reasons.reddit_refused, 1);
  assert.equal(net.calls.length, 0);
});

test("a redirect is not followed, and a URL with credentials or another scheme is not requested", async () => {
  const net = network((url) => (url.pathname === "/a" ? reply("", 302, { location: "https://www.reddit.com/a" }) : undefined));
  const fetcher = createFetcher({ fetch: net.fetch, lookup: net.lookup, clock: net.clock });
  assert.deepEqual(await fetcher.get("https://h.example/a"), { reason: "redirect" });
  assert.deepEqual(await fetcher.get("https://user:pw@h.example/a"), { reason: "url_has_credentials" });
  assert.deepEqual(await fetcher.get("file:///etc/hosts"), { reason: "bad_url" });
  assert.equal(net.calls.length, 2);
});

test("a request that never answers, and a body that never ends, both stop at the timeout", async () => {
  const net = network((url) => {
    if (url.pathname === "/silent") return new Promise(() => {});
    if (url.pathname === "/stalled") return new Response(new ReadableStream({ start: () => {} }));
    return undefined;
  });
  const fetcher = createFetcher({ fetch: net.fetch, lookup: net.lookup, clock: net.clock, timeoutMs: 20 });
  assert.deepEqual(await fetcher.get("https://h.example/silent"), { reason: "timeout" });
  assert.deepEqual(await fetcher.get("https://h.example/stalled"), { reason: "timeout" });
});

test("a response over the size limit is unread", async () => {
  const big = "x".repeat(2 * 1024 * 1024 + 1);
  const net = network(hnRoute(() => reply(big)));
  const run = await collect(["--source", "hn"], { net });
  assert.deepEqual(tally(run, "hn").unread_reasons, { too_large: 1 });
});

test("failures are counted as unread with a reason, never as a zero", async () => {
  const net = network((url) => {
    if (url.pathname === "/robots.txt") return undefined;
    if (url.hostname === "hn.algolia.com") return reply("", 429);
    if (url.hostname === "api.github.com") return reply("not json");
    if (url.hostname === "feeds.example") return reply("<html>a sign-in page</html>");
    return undefined;
  });
  const run = await collect(["--source", "hn,github,rss,discourse,appstore", "--feed", "https://feeds.example/a"], { net });
  const reasons = Object.fromEntries(run.result.tallies.map((t) => [t.channel, t.unread_reasons]));
  assert.deepEqual(reasons, {
    hn: { http_429: 1 },
    github: { bad_response: 1 },
    rss: { bad_response: 1 },
    discourse: { missing_input: 1 },
    appstore: { no_adapter: 1 },
  });
  for (const t of run.result.tallies) assert.equal(t.read + t.unread, t.attempted);
  assert.ok(!net.calls.some((c) => /apple/.test(c.url.hostname)));
});

test("caps are fixed in code: --cap lowers them and cannot raise them", async () => {
  const net = () => network(hnRoute(() => reply(hits(500))));
  const high = await collect(["--source", "hn", "--cap", "999999"], { net: net() });
  assert.equal(high.result.caps.hn, CAPS.hn);
  assert.equal(high.result.items.length, CAPS.hn);
  const low = await collect(["--source", "hn", "--cap", "3"], { net: net() });
  assert.equal(low.result.caps.hn, 3);
  assert.equal(low.result.items.length, 3);
  assert.equal(low.calls[1].url.searchParams.get("hitsPerPage"), "3");
});

test("adapters read their documented shapes and never request a link found in a page", async () => {
  const link = "https://elsewhere.example/follow-me";
  const net = network((url) => {
    if (url.pathname === "/robots.txt") return undefined;
    if (url.hostname === "api.github.com") return reply({ items: [{ html_url: "https://github.com/a/b/issues/1", title: "Title", body: `see ${link}` }] });
    if (url.hostname === "forum.example")
      return reply({ posts: [{ topic_id: 4, post_number: 2, blurb: "a <b>blurb</b>" }], topics: [{ id: 4, slug: "a-topic" }] });
    if (url.hostname === "feeds.example")
      return reply(
        `<rss><channel><item><title>One</title><link>${link}</link><description><![CDATA[<p>body ${link}</p>]]></description></item></channel></rss>`,
      );
    return undefined;
  });
  const run = await collect(["--source", "github,discourse,rss", "--repo", "a/b", "--site", "forum.example", "--feed", "https://feeds.example/f"], { net });
  assert.deepEqual(
    run.result.items.map((i) => [i.channel, i.url, i.verification_status]),
    [
      ["github", "https://github.com/a/b/issues/1", "original_read"],
      ["discourse", "https://forum.example/t/a-topic/4/2", "search_snippet"],
      ["rss", link, "original_read"],
    ],
  );
  assert.equal(net.calls.find((c) => c.url.pathname === "/search/issues").url.searchParams.get("q"), "label printing repo:a/b is:issue");
  assert.ok(!net.calls.some((c) => c.url.hostname === "elsewhere.example"));
});

test("an Atom entry's link attribute is read", async () => {
  const net = network((url) =>
    url.pathname === "/f" ? reply('<feed xmlns="a"><entry><title>T</title><link rel="alternate" href="https://h.example/e"/><summary>s</summary></entry></feed>') : undefined,
  );
  const run = await collect(["--source", "rss", "--feed", "https://feeds.example/f"], { net });
  assert.equal(run.result.items[0].url, "https://h.example/e");
  assert.equal(run.result.items[0].excerpt, "T s");
});

test("search: phrases per target site and --site host, stored as snippets whose URLs are never requested", async () => {
  const net = network((url) => {
    if (url.hostname !== "api.search.brave.com" || url.pathname === "/robots.txt") return undefined;
    const site = url.searchParams.get("q").match(/^site:(\S+)/)[1];
    return reply({ web: { results: [{ url: `https://${site}/p`, title: "T", description: "<strong>d</strong>" }] } });
  });
  const run = await collect(["--source", "search", "--site", "forum.example"], { net, env: { BRAVE_SEARCH_API_KEY: "k-123" } });
  const channels = run.result.items.map((i) => i.channel);
  assert.deepEqual(channels, ["reddit", "g2", "capterra", "trustpilot", "amazon", "youtube", "producthunt", "yelp", "forum-example"]);
  assert.ok(run.result.items.every((i) => i.verification_status === "search_snippet" && i.excerpt === "T d"));
  assert.ok(net.calls.every((c) => c.url.hostname === "api.search.brave.com"));
  const sent = net.calls.map((c) => c.url.searchParams.get("q") || "").join("\n");
  for (const phrase of UNSERVED_DEMAND_PHRASES) assert.ok(sent.includes(`"${phrase}"`), phrase);
  assert.ok(net.calls.slice(1).every((c) => c.url.searchParams.get("q").includes("label printing")));
});

test("search: the number of requests in a run is limited, and what was not asked is counted unread", async () => {
  const net = network();
  const args = ["--source", "search"];
  for (let i = 0; i < 5; i++) args.push("--query", `q${i}`, "--site", `s${i}.example`);
  const run = await collect(args, { net, env: { BRAVE_SEARCH_API_KEY: "k-123" } });
  assert.equal(net.calls.filter((c) => c.url.pathname !== "/robots.txt").length, 60);
  const skipped = run.result.tallies.reduce((n, t) => n + (t.unread_reasons.request_cap || 0), 0);
  assert.equal(skipped, 13 * 8 - 60);
});

test("search with no key is skipped: no request, every channel unread no_key", async () => {
  const run = await collect(["--source", "search", "--site", "forum.example"]);
  assert.equal(run.calls.length, 0);
  assert.equal(run.result.tallies.length, 9);
  for (const t of run.result.tallies) assert.deepEqual([t.attempted, t.read, t.unread, t.unread_reasons], [1, 0, 1, { no_key: 1 }]);
});

test("the search key: in no request URL, in no header to another host, and its exact text echoed back is not written or printed", async () => {
  const key = "zzKEYzz-9f3a71c4";
  const routes = [
    () => reply({ web: { results: [{ url: `https://reddit.com/${key}`, title: key, description: `zzKEY${ZERO_WIDTH}zz-9f3a71c4` }] } }),
    () => Promise.reject(new Error(`boom ${key}`)),
    () => reply(key, 500),
  ];
  for (const answer of routes) {
    const net = network((url) => (url.hostname === "api.search.brave.com" && url.pathname !== "/robots.txt" ? answer() : undefined));
    const run = await collect(["--source", "search,hn", "--query", "thermal printer"], { net, env: { BRAVE_SEARCH_API_KEY: key } });
    assert.equal(run.code, 0);
    for (const output of [run.stdout, run.stderr]) assert.ok(!output.includes(key));
    assert.ok(!run.raw.includes(key));
    assert.ok(net.calls.some((c) => c.url.hostname === "api.search.brave.com" && c.url.pathname !== "/robots.txt"));
    assert.ok(net.calls.some((c) => c.url.hostname === "hn.algolia.com" && c.url.searchParams.has("query")));
    for (const c of net.calls) {
      assert.ok(!c.url.href.includes(key));
      if (c.url.hostname !== "api.search.brave.com") assert.ok(!JSON.stringify(c.options.headers).includes(key));
    }
  }
  const throwing = { clock: { ...fakeClock(), date: () => { throw new Error(key); } }, fetch: async () => reply(""), lookup: async () => [PUBLIC] };
  const failed = await collect(["--source", "search"], { net: { ...throwing, calls: [] }, env: { BRAVE_SEARCH_API_KEY: key } });
  assert.equal(failed.code, 2);
  assert.ok(!failed.stderr.includes(key) && !failed.stdout.includes(key));
});

test("a feed on the search host does not receive the key", async () => {
  const net = network();
  await collect(["--source", "rss", "--feed", "https://api.search.brave.com/feed"], { net, env: { BRAVE_SEARCH_API_KEY: "k-123" } });
  assert.ok(net.calls.length > 0);
  assert.ok(net.calls.every((c) => !c.options.headers["x-subscription-token"]));
});

test("refuses a folder that is not in git, or not ignored, or already has the file; nothing is requested", async () => {
  for (const folder of [temp(), repo(""), path.join(temp(), "missing")]) {
    const run = await collect(["--source", "hn"], { folder });
    assert.equal(run.code, 2);
    assert.equal(run.calls.length, 0);
    assert.ok(!fs.existsSync(path.join(folder, OUTPUT)));
  }
  const folder = repo();
  fs.writeFileSync(path.join(folder, OUTPUT), "keep me");
  const run = await collect(["--source", "hn"], { folder });
  assert.equal(run.code, 2);
  assert.equal(run.calls.length, 0);
  assert.equal(fs.readFileSync(path.join(folder, OUTPUT), "utf8"), "keep me");
});

test("a file that appears while collecting is not overwritten", async () => {
  const folder = repo();
  const net = network(() => void fs.writeFileSync(path.join(folder, OUTPUT), "other"));
  const run = await collect(["--source", "hn"], { folder, net });
  assert.equal(run.code, 2);
  assert.equal(fs.readFileSync(path.join(folder, OUTPUT), "utf8"), "other");
});

test("writes nothing but its one file in the run folder, and takes no other target", async () => {
  const folder = repo();
  const before = fs.readdirSync(folder);
  await collect(["--source", "hn"], { folder });
  assert.deepEqual(fs.readdirSync(folder).sort(), [...before, OUTPUT].sort());
  const other = await collect(["--source", "hn", "--out", "x.json"]);
  assert.equal(other.code, 2);
});

test("usage errors: unknown source or flag, missing inbox, bad repo, site or cap", async () => {
  for (const args of [
    ["--source", "playstore"],
    ["--source", "hn", "--nope"],
    ["--source", "inbox"],
    ["--source", "hn", "--inbox", "x"],
    ["--source", "github", "--repo", "a b"],
    ["--source", "discourse", "--site", "h.example/path"],
    ["--source", "hn", "--cap", "0"],
    [],
  ]) {
    const run = await collect(args);
    assert.equal(run.code, 2, args.join(" "));
    assert.match(run.stderr, /^usage:/);
    assert.equal(run.calls.length, 0);
  }
});

const inboxRun = (inbox, extra = []) => collect(["--source", "inbox", "--inbox", inbox, ...extra]);

test("inbox: text files are read and tagged; images, other types and subfolders are listed unread", async () => {
  const box = temp();
  fs.writeFileSync(path.join(box, "a.screenshot.txt"), "from a picture");
  fs.writeFileSync(path.join(box, "b.md"), "a note\r\nsecond line");
  fs.writeFileSync(path.join(box, "c.png"), "not really a png");
  fs.writeFileSync(path.join(box, "d.pdf"), "x");
  fs.writeFileSync(path.join(box, "e.txt"), Buffer.from([1, 0, 2, 0]));
  fs.writeFileSync(path.join(box, "f.txt"), Buffer.from(`${String.fromCharCode(0xfeff)}wide text`, "utf16le"));
  fs.mkdirSync(path.join(box, "sub"));
  fs.writeFileSync(path.join(box, "sub", "deep.txt"), "never read");
  const run = await inboxRun(box);
  assert.deepEqual(
    run.result.items.map((i) => [i.excerpt, i.verification_status, i.url]),
    [
      ["from a picture", "screenshot_read", ""],
      ["a note second line", "operator_note", ""],
      ["wide text", "operator_note", ""],
    ],
  );
  assert.deepEqual(tally(run, "inbox"), {
    channel: "inbox",
    attempted: 7,
    read: 3,
    unread: 4,
    unread_reasons: { image_needs_transcription: 1, not_text: 2, not_a_file: 1 },
  });
  assert.equal(run.calls.length, 0);
});

test("inbox: a link or junction that leads outside the folder is not read", async (t) => {
  const box = temp();
  const outside = temp();
  fs.writeFileSync(path.join(outside, "secret.txt"), "outside words");
  fs.symlinkSync(outside, path.join(box, "escape.txt"), "junction");
  let expected = 1;
  try {
    fs.symlinkSync(path.join(outside, "secret.txt"), path.join(box, "file-link.txt"), "file");
    expected = 2;
  } catch {
    t.diagnostic("this account cannot create file links; the folder link was tested");
  }
  const run = await inboxRun(box);
  assert.equal(run.result.items.length, 0);
  assert.equal(tally(run, "inbox").unread_reasons.outside_folder, expected);
  assert.ok(!run.raw.includes("outside words"));
});

test("inbox: a file over the size limit and files over the count limit are unread", async () => {
  const box = temp();
  fs.writeFileSync(path.join(box, "000.txt"), "x".repeat(64 * 1024 + 1));
  for (let i = 1; i <= CAPS.inbox + 2; i++) fs.writeFileSync(path.join(box, `${String(i).padStart(3, "0")}.txt`), `note ${i}`);
  const run = await inboxRun(box, ["--cap", "999"]);
  assert.equal(run.result.items.length, CAPS.inbox);
  assert.deepEqual(tally(run, "inbox").unread_reasons, { too_large: 1, file_limit: 2 });
  const low = await inboxRun(box, ["--cap", "2"]);
  assert.equal(low.result.items.length, 2);
});

test("inbox: email shapes, scheme and www. links, a listed domain ending, @ and u/ handles and a long digit run are replaced; a plain name is kept", async () => {
  const box = temp();
  fs.writeFileSync(
    path.join(box, "n.txt"),
    `Zorp Quill wrote: mail zq+a@post.mail.example, ask @zorp_q or u/zorpq, see https://h.example/x?y=1, www.h.example and shop.example.com/a, call +1 (555) 010-4477 or ${String.fromCharCode(0xff20)}fullwidth, a${ZERO_WIDTH}@b.example. It took 3 days, e.g. 20 labels.`,
  );
  const run = await inboxRun(box);
  assert.equal(
    run.result.items[0].excerpt,
    "Zorp Quill wrote: mail [email], ask [handle] or [handle], see [link] [link] and [link] call [phone] or [handle], [email]. It took 3 days, e.g. 20 labels.",
  );
  assert.equal(screen("nothing to replace"), "nothing to replace");
});

test("inbox: the screen runs before truncation, and a missing folder is unread", async () => {
  const box = temp();
  fs.writeFileSync(path.join(box, "n.txt"), `${"w ".repeat(996)}someone@post.mail.example`);
  const run = await inboxRun(box);
  assert.ok(!run.result.items[0].excerpt.includes("someone"));
  const gone = await inboxRun(path.join(box, "nope"));
  assert.deepEqual(tally(gone, "inbox").unread_reasons, { inbox_unreadable: 1 });
});

test("inbox: a long hostile file is screened quickly", () => {
  const started = Date.now();
  for (const unit of ["a", "a.", "1 ", "a@", "@", "http://", "a-"]) screen(unit.repeat(64 * 1024 / unit.length));
  assert.ok(Date.now() - started < 20000);
});

test("the .mjs entry runs and gives the usage error without any request", () => {
  const entry = path.join(__dirname, "..", "collect-sources.mjs");
  const run = spawnSync(process.execPath, [entry], { encoding: "utf8" });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /^usage: node scripts\/collect-sources\.mjs --run/);
  assert.equal(run.stdout, "");
});

test("API hosts: the constant lists exactly the two hosts and cannot be changed", () => {
  assert.deepEqual(API_HOSTS, ["api.search.brave.com", "api.stackexchange.com"]);
  assert.ok(Object.isFrozen(API_HOSTS));
});

const UNLISTED = ["forum.example", "api.search.brave.com.example", "stackexchange.com"];
const LISTED = ["api.search.brave.com", "api.stackexchange.com"];
async function behindRobots(host, answer) {
  const net = network((url) => (url.pathname === "/robots.txt" ? answer() : reply("body")));
  const fetcher = createFetcher({ fetch: net.fetch, lookup: net.lookup, clock: net.clock });
  return { got: await fetcher.get(`https://${host}/2.3/x`), paths: net.calls.map((c) => c.url.pathname) };
}

for (const status of [400, 403]) {
  test(`API hosts: a ${status} on /robots.txt means allowed on a listed host and not allowed on any other`, async () => {
    for (const host of LISTED) assert.deepEqual((await behindRobots(host, () => reply("", status))).got, { text: "body" }, host);
    for (const host of UNLISTED) assert.deepEqual((await behindRobots(host, () => reply("", status))).got, { reason: "robots_unavailable" }, host);
  });
}

test("API hosts: a 200 with a Disallow covering the API path means not allowed, and the path is not requested", async () => {
  for (const host of LISTED) {
    const run = await behindRobots(host, () => reply("User-agent: *\nDisallow: /2.3/\n"));
    assert.deepEqual(run, { got: { reason: "robots_disallowed" }, paths: ["/robots.txt"] }, host);
  }
});

test("API hosts: a server error, a redirect or no answer on /robots.txt means not allowed on listed and unlisted hosts", async () => {
  const answers = [() => reply("", 500), () => reply("", 503), () => reply("", 301, { location: "https://other.example/r" }), () => Promise.reject(new TypeError("fetch failed"))];
  for (const answer of answers) {
    for (const host of [...LISTED, ...UNLISTED]) assert.deepEqual((await behindRobots(host, answer)).got, { reason: "robots_unavailable" }, host);
  }
});

const throttledRobots = (host) => network((url) => (url.hostname === host && url.pathname === "/robots.txt" ? reply("", 429, { "retry-after": "60" }) : undefined));

test("API hosts: a 429 on /robots.txt of the Stack Exchange host sends it nothing more, and every query is unread throttled", async () => {
  const net = throttledRobots("api.stackexchange.com");
  const run = await collect(["--source", "stackoverflow", "--query", "one"], { net });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(net.calls.map((c) => c.url.href), ["https://api.stackexchange.com/robots.txt"]);
  assert.deepEqual(tally(run, "stackoverflow"), { channel: "stackoverflow", attempted: 2, read: 0, unread: 2, unread_reasons: { throttled: 2 } });
});

test("API hosts: a 429 on /robots.txt of the search host sends no search request, and every query is unread throttled", async () => {
  const net = throttledRobots("api.search.brave.com");
  const run = await collect(["--source", "search", "--site", "forum.example"], { net, env: { BRAVE_SEARCH_API_KEY: "k-123" } });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(net.calls.map((c) => c.url.href), ["https://api.search.brave.com/robots.txt"]);
  assert.equal(run.result.tallies.length, 9);
  for (const t of run.result.tallies) assert.deepEqual([t.attempted, t.read, t.unread, t.unread_reasons], [3, 0, 3, { throttled: 3 }], t.channel);
});

test("API hosts: a 403 on /robots.txt of the Stack Exchange host still lets the API request go", async () => {
  const net = network((url) => (url.hostname === "api.stackexchange.com" && url.pathname === "/robots.txt" ? reply("", 403) : undefined));
  const run = await collect(["--source", "stackoverflow"], { net });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(net.calls.map((c) => c.url.pathname), ["/robots.txt", "/2.3/search/advanced"]);
});

test("robots.txt: precedence is by the normalized length, so escapes do not make an Allow longer", () => {
  const { rules } = parseRobots("User-agent: *\nAllow: /%61\nDisallow: /ab");
  assert.equal(robotsAllows(rules, new URL("https://h.example/ab")), false);
});

test("the search key is sent on the search request only, never on a robots.txt fetch", async () => {
  const net = network();
  await collect(["--source", "search"], { net, env: { BRAVE_SEARCH_API_KEY: "k-123" } });
  const robots = net.calls.filter((c) => c.url.pathname === "/robots.txt");
  assert.equal(robots.length, 1);
  assert.equal(robots[0].options.headers["x-subscription-token"], undefined);
  const searches = net.calls.filter((c) => c.url.pathname !== "/robots.txt");
  assert.ok(searches.length > 0);
  assert.ok(searches.every((c) => c.options.headers["x-subscription-token"] === "k-123"));
});

const STACK = "api.stackexchange.com";
function stack(...answers) {
  let n = 0;
  return network((url) => {
    if (url.hostname !== STACK) return undefined;
    if (url.pathname === "/robots.txt") return reply("", 400);
    return (answers[n++] || (() => reply({ items: [] })))();
  });
}
const question = (id) => ({ link: `https://stackoverflow.com/questions/${id}/q`, title: "A &quot;label&quot; question", body: "<p>it &amp; fails</p>" });
const asked = (net) => net.calls.filter((c) => c.url.pathname !== "/robots.txt");
const stackRun = (net, extra = []) => collect(["--source", "stackoverflow", ...extra], { net, env: { BRAVE_SEARCH_API_KEY: "k-123" } });

test("stackoverflow: GET of the documented search method with no key, stored as read questions", async () => {
  const net = stack(() => reply({ items: [question(1)], quota_remaining: 299 }));
  const run = await stackRun(net);
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(
    run.result.items.map((i) => [i.channel, i.url, i.excerpt, i.verification_status]),
    [["stackoverflow", "https://stackoverflow.com/questions/1/q", 'A "label" question it & fails', "original_read"]],
  );
  const [call] = asked(net);
  assert.equal(call.url.pathname, "/2.3/search/advanced");
  assert.deepEqual(Object.fromEntries(call.url.searchParams), { q: "label printing", site: "stackoverflow", order: "desc", sort: "relevance", filter: "withbody", pagesize: "30" });
  for (const c of net.calls) {
    assert.equal(c.options.method, "GET");
    assert.deepEqual(Object.keys(c.options.headers).sort(), ["accept", "user-agent"]);
  }
  assert.ok(!net.calls.some((c) => c.url.hostname === "stackoverflow.com"));
});

test("stackoverflow: the cap is fixed in code and --cap only lowers it", async () => {
  const many = () => stack(() => reply({ items: Array.from({ length: 100 }, (_, i) => question(i)) }));
  const high = await stackRun(many(), ["--cap", "999"]);
  assert.equal(CAPS.stackoverflow, 30);
  assert.equal(high.result.items.length, 30);
  const low = await stackRun(many(), ["--cap", "2"]);
  assert.equal(low.result.items.length, 2);
});

test("stackoverflow: the answer's backoff is waited out before the next request to that host", async () => {
  const net = stack(() => reply({ items: [], backoff: 12 }));
  const run = await stackRun(net, ["--query", "one"]);
  assert.equal(run.code, 0);
  const [first, second] = asked(net);
  assert.ok(second.at - first.at >= 12000, String(second.at - first.at));
});

test("stackoverflow: a backoff over 30 seconds sends no further request and the rest is unread", async () => {
  const net = stack(() => reply({ items: [question(1)], backoff: 600 }));
  const run = await stackRun(net, ["--query", "one"]);
  assert.equal(asked(net).length, 1);
  assert.deepEqual(tally(run, "stackoverflow"), { channel: "stackoverflow", attempted: 2, read: 1, unread: 1, unread_reasons: { backoff_too_long: 1 } });
});

for (const [name, answer, reason] of [
  ["a throttle error", () => reply({ error_id: 502, error_name: "throttle_violation", error_message: "m" }, 400), "throttled"],
  ["a 429", () => reply("", 429), "throttled"],
  ["a used-up quota on an empty answer", () => reply({ items: [], quota_remaining: 0 }), "daily_quota_used"],
]) {
  test(`stackoverflow: ${name} ends the source as unread with its reason`, async () => {
    const net = stack(answer);
    const run = await stackRun(net, ["--query", "one", "--query", "two"]);
    assert.equal(asked(net).length, 1);
    const t = tally(run, "stackoverflow");
    assert.equal(t.read, 0);
    assert.equal(t.unread_reasons[reason], t.unread);
    assert.ok(t.unread >= 2);
  });
}

test("stackoverflow: what was read before the quota ran out is kept", async () => {
  const net = stack(() => reply({ items: [question(1)], quota_remaining: 0 }));
  const run = await stackRun(net, ["--query", "one"]);
  assert.deepEqual(tally(run, "stackoverflow"), { channel: "stackoverflow", attempted: 2, read: 1, unread: 1, unread_reasons: { daily_quota_used: 1 } });
});

test("stackoverflow: another error is unread and the next query is still asked", async () => {
  const net = stack(() => reply({ error_id: 400, error_name: "bad_parameter" }, 400), () => reply("not json"));
  const run = await stackRun(net, ["--query", "one"]);
  assert.equal(asked(net).length, 2);
  assert.deepEqual(tally(run, "stackoverflow").unread_reasons, { http_400: 1, bad_response: 1 });
});

test("refused ranges: the constant lists exactly these and cannot be changed", () => {
  assert.deepEqual(REFUSED_RANGES, [
    "0.0.0.0/8",
    "10.0.0.0/8",
    "100.64.0.0/10",
    "127.0.0.0/8",
    "169.254.0.0/16",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "::/128",
    "::1/128",
    "fc00::/7",
    "fe80::/10",
    "fec0::/10",
    "64:ff9b::/96",
    "64:ff9b:1::/48",
    "2002::/16",
    "224.0.0.0/4",
    "240.0.0.0/4",
    "ff00::/8",
  ]);
  assert.ok(Object.isFrozen(REFUSED_RANGES));
});

for (const address of [
  "https://127.0.0.1/f",
  "https://10.1.2.3/f",
  "https://172.16.0.1/f",
  "https://192.168.1.1/f",
  "https://169.254.169.254/f",
  "https://0.0.0.0/f",
  "https://100.64.0.1/f",
  "https://[::1]/f",
  "https://[::]/f",
  "https://[fe80::1]/f",
  "https://[fec0::1]/f",
  "https://[fc00::1]/f",
  "https://[::ffff:127.0.0.1]/f",
  "https://[::ffff:7f00:1]/f",
  "https://2130706433/f",
  "https://[64:ff9b::7f00:1]/f",
  "https://[64:ff9b:1::a00:1]/f",
  "https://[2002:7f00:1::]/f",
  "https://224.0.0.1/f",
  "https://240.0.0.1/f",
  "https://255.255.255.255/f",
  "https://[ff02::1]/f",
]) {
  test(`a literal private address is unread and nothing is sent: ${address}`, async () => {
    const run = await collect(["--source", "rss", "--feed", address]);
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(tally(run, "rss").unread_reasons, { private_address: 1 });
    assert.equal(run.calls.length, 0);
  });
}

test("a public literal address is requested, pinned to itself, with no lookup", async () => {
  for (const [address, pinned] of [
    ["https://203.0.113.5/f", { address: "203.0.113.5", family: 4 }],
    ["https://[2001:db8::5]/f", { address: "2001:db8::5", family: 6 }],
    ["https://172.32.0.1/f", { address: "172.32.0.1", family: 4 }],
    ["https://100.128.0.1/f", { address: "100.128.0.1", family: 4 }],
  ]) {
    const net = network();
    await collect(["--source", "rss", "--feed", address], { net });
    assert.deepEqual(net.calls.map((c) => c.url.pathname), ["/robots.txt", "/f"], address);
    for (const c of net.calls) assert.deepEqual(c.options.pinned, pinned, address);
    assert.deepEqual(net.lookups, []);
  }
});

for (const [name, answers] of [
  ["a private address", [{ address: "10.0.0.7", family: 4 }]],
  ["a public and then a private address", [PUBLIC, { address: "192.168.0.9", family: 4 }]],
  ["an IPv4-mapped private address", [{ address: "::ffff:169.254.169.254", family: 6 }]],
  ["a link-local address with a zone", [{ address: "fe80::1%eth0", family: 6 }]],
]) {
  test(`a name that resolves to ${name} is unread, with no request, and is looked up once`, async () => {
    const net = network(undefined, fakeClock(), () => answers);
    const fetcher = createFetcher({ fetch: net.fetch, lookup: net.lookup, clock: net.clock });
    assert.deepEqual(await fetcher.get("https://inside.example/a"), { reason: "private_address" });
    assert.deepEqual(await fetcher.get("https://inside.example/b"), { reason: "private_address" });
    assert.equal(net.calls.length, 0);
    assert.deepEqual(net.lookups, ["inside.example"]);
  });
}

test("a failed, empty, unusable or unanswered lookup is dns_error, with no request", async () => {
  for (const resolve of [
    () => Promise.reject(new Error("ENOTFOUND")),
    () => [],
    () => [{ address: "not an address", family: 4 }],
    () => new Promise(() => {}),
  ]) {
    const net = network(undefined, fakeClock(), resolve);
    const fetcher = createFetcher({ fetch: net.fetch, lookup: net.lookup, clock: net.clock, timeoutMs: 20 });
    assert.deepEqual(await fetcher.get("https://gone.example/a"), { reason: "dns_error" });
    assert.deepEqual(await fetcher.get("https://gone.example/b"), { reason: "dns_error" });
    assert.equal(net.calls.length, 0);
    assert.equal(net.lookups.length, 1);
  }
});

test("the pin: the first resolved address goes on robots.txt and on every request; one lookup per host, never the real DNS", async (t) => {
  const real = t.mock.method(dns.promises, "lookup", async () => {
    throw new Error("the real DNS was asked");
  });
  let asked = 0;
  const net = network(undefined, fakeClock(), () => [{ address: `203.0.113.${20 + asked++}`, family: 4 }, PUBLIC]);
  const run = await collect(["--source", "hn,github", "--query", "one", "--query", "two"], { net });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(net.lookups, ["hn.algolia.com", "api.github.com"]);
  assert.equal(net.calls.length, 8);
  for (const c of net.calls) {
    const address = c.url.hostname === "hn.algolia.com" ? "203.0.113.20" : "203.0.113.21";
    assert.deepEqual(c.options.pinned, { address, family: 4 });
  }
  assert.equal(real.mock.callCount(), 0);
});

function fakeRequest({ status = 200, headers = {}, body = "ok" } = {}) {
  const seen = [];
  const request = (url, options, onResponse) => {
    seen.push({ url: new URL(url), options });
    const response = Object.assign(Readable.from([Buffer.from(body)]), { statusCode: status, headers });
    return Object.assign(new EventEmitter(), { end: () => onResponse(response) });
  };
  return { seen, request };
}
function answerOf(lookup, options) {
  let got;
  lookup("some.other.name", options, (...args) => (got = args));
  return got;
}

test("the default transport: its lookup answers only the pinned address, in both callback forms", async () => {
  for (const pinned of [{ address: "203.0.113.10", family: 4 }, { address: "2001:db8::5", family: 6 }]) {
    const { seen, request } = fakeRequest();
    const signal = new AbortController().signal;
    const headers = { "user-agent": USER_AGENT, accept: "application/json" };
    await createTransport({ request })("https://h.example./a?b=1", { headers, signal, pinned });
    const [{ url, options }] = seen;
    assert.equal(url.pathname + url.search, "/a?b=1");
    assert.equal(options.method, "GET");
    assert.equal(options.agent, false);
    assert.equal(options.signal, signal);
    assert.deepEqual(options.headers, { ...headers, "accept-encoding": "gzip, deflate, br" });
    assert.equal(options.servername, "h.example");
    assert.deepEqual(answerOf(options.lookup, { all: true }), [null, [pinned]]);
    assert.deepEqual(answerOf(options.lookup, { all: false }), [null, pinned.address, pinned.family]);
  }
});

test("the default transport: no servername for a literal address or for plain http", async () => {
  for (const href of ["https://203.0.113.5/", "https://[2001:db8::5]/", "http://h.example/"]) {
    const { seen, request } = fakeRequest();
    await createTransport({ request })(href, { headers: {}, pinned: PUBLIC });
    assert.equal(seen[0].options.servername, undefined, href);
  }
});

test("the default transport: rejects with no pinned address, and makes no request", async () => {
  const { seen, request } = fakeRequest();
  const transport = createTransport({ request });
  await assert.rejects(transport("https://h.example/", { headers: {} }));
  await assert.rejects(transport("https://h.example/", { headers: {}, pinned: { address: "h.example", family: 4 } }));
  assert.equal(seen.length, 0);
});

test("the default transport: the answer has a status, headers, a web stream body, and a compressed body is opened", async () => {
  const send = (answer) => createTransport({ request: fakeRequest(answer).request })("https://h.example/", { headers: {}, pinned: PUBLIC });
  const plain = await send({ status: 302, headers: { location: "https://x.example/" }, body: "moved" });
  assert.equal(plain.status, 302);
  assert.equal(plain.headers.get("Location"), "https://x.example/");
  assert.equal(plain.headers.get("content-length"), null);
  assert.equal(plain.redirected, false);
  assert.equal(plain.type, "basic");
  assert.equal(await new Response(plain.body).text(), "moved");
  for (const [encoding, pack] of [["gzip", zlib.gzipSync], ["deflate", zlib.deflateSync], ["br", zlib.brotliCompressSync]]) {
    const packed = await send({ headers: { "content-encoding": encoding }, body: pack("opened text") });
    assert.equal(await new Response(packed.body).text(), "opened text", encoding);
  }
});

test("the default transport: a run with no fetch injected uses it, not the global fetch", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("the global fetch was used");
  });
  const seen = [];
  t.mock.method(https, "request", (url, options, onResponse) => {
    seen.push(options);
    const robots = new URL(url).pathname === "/robots.txt";
    const response = Object.assign(Readable.from([Buffer.from(robots ? "" : JSON.stringify(hits(1)))]), { statusCode: robots ? 404 : 200, headers: {} });
    return Object.assign(new EventEmitter(), { end: () => onResponse(response) });
  });
  const folder = repo();
  const code = await main(["--run", folder, "--topic", "label printing", "--source", "hn"], {
    lookup: async () => [PUBLIC],
    clock: fakeClock(),
    env: {},
    out: () => {},
    err: () => {},
  });
  assert.equal(code, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder, OUTPUT), "utf8")).items.length, 1);
  assert.equal(seen.length, 2);
  for (const options of seen) assert.deepEqual(answerOf(options.lookup, { all: true }), [null, [PUBLIC]]);
});

test("robots.txt: a pattern written outside ASCII matches the encoded request path", async () => {
  const net = network((url) => (url.pathname === "/robots.txt" ? reply("User-agent: *\nDisallow: /caf\u00e9\n") : reply("<rss></rss>")));
  const run = await collect(["--source", "rss", "--feed", "https://feeds.example/caf\u00e9/feed"], { net });
  assert.deepEqual(tally(run, "rss").unread_reasons, { robots_disallowed: 1 });
  assert.equal(net.calls.length, 1);
  const allows = (text, p) => robotsAllows(parseRobots(text).rules, new URL(`https://h.example${p}`));
  assert.equal(allows("User-agent: *\nDisallow: /\u{1F600}", "/%F0%9F%98%80"), false);
  assert.equal(allows("User-agent: *\nDisallow: /caf%C3%A9\nAllow: /caf\u00e9", "/caf\u00e9"), true);
});

test("robots.txt: a pattern with a lone surrogate does not throw", () => {
  const rules = parseRobots(`User-agent: *\nDisallow: /a${String.fromCharCode(0xd800)}\nDisallow: /b`).rules;
  assert.equal(robotsAllows(rules, new URL("https://h.example/b")), false);
  assert.equal(robotsAllows(rules, new URL("https://h.example/c")), true);
});

for (const [name, answer] of [
  ["posts that are not a list", { grouped_search_result: {}, posts: {} }],
  ["posts that are null", { grouped_search_result: {}, posts: null }],
  ["a slug that cannot be encoded", { posts: [{ topic_id: 1, post_number: 1, blurb: "b" }], topics: [{ id: 1, slug: "\ud800" }] }],
]) {
  test(`an answer with ${name} is unread bad_response and the run goes on`, async () => {
    const net = network((url) => (url.hostname === "forum.example" && url.pathname !== "/robots.txt" ? reply(answer) : undefined));
    const run = await collect(["--source", "discourse,hn", "--site", "forum.example"], { net });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(tally(run, "discourse").unread_reasons, { bad_response: 1 });
    assert.ok(net.calls.some((c) => c.url.hostname === "hn.algolia.com"));
  });
}

test("a backoff over 30 seconds stops the host for the rest of the run, however long is waited", async () => {
  const net = network();
  const fetcher = createFetcher({ fetch: net.fetch, lookup: net.lookup, clock: net.clock });
  fetcher.holdOff("h.example", 31000);
  await net.clock.sleep(5000);
  assert.deepEqual(await fetcher.get("https://h.example/a"), { reason: "backoff_too_long" });
  await net.clock.sleep(600000);
  assert.deepEqual(await fetcher.get("https://h.example/b"), { reason: "backoff_too_long" });
  assert.equal(net.calls.length, 0);
  assert.ok((await fetcher.get("https://other.example/a")).reason !== "backoff_too_long");
});

test("stackoverflow: after the quota is used up, queries not asked are unread even with the cap full", async () => {
  const net = stack(() => reply({ items: [question(1), question(2)], quota_remaining: 0 }));
  const run = await stackRun(net, ["--query", "one", "--query", "two", "--cap", "1"]);
  assert.equal(asked(net).length, 1);
  assert.deepEqual(tally(run, "stackoverflow"), { channel: "stackoverflow", attempted: 3, read: 1, unread: 2, unread_reasons: { daily_quota_used: 2 } });
});

test("stackoverflow: with no stop, a full cap asks no more and tallies nothing", async () => {
  const net = stack(() => reply({ items: [question(1)] }));
  const run = await stackRun(net, ["--query", "one", "--cap", "1"]);
  assert.equal(asked(net).length, 1);
  assert.deepEqual(tally(run, "stackoverflow"), { channel: "stackoverflow", attempted: 1, read: 1, unread: 0, unread_reasons: {} });
});

function wire(answer) {
  const seen = [];
  const request = (url, options, onResponse) => {
    const outgoing = Object.assign(new EventEmitter(), { destroyed: false });
    const entry = { url: new URL(url), options, outgoing, response: null };
    seen.push(entry);
    outgoing.destroy = (error) => {
      outgoing.destroyed = true;
      if (error) process.nextTick(() => outgoing.emit("error", error));
    };
    outgoing.end = () => {
      const got = answer(entry.url, outgoing);
      if (!got) return;
      const { status = 200, headers = {}, body = "" } = got;
      const stream = body instanceof Readable ? body : Readable.from([Buffer.from(body)]);
      entry.response = Object.assign(stream, { statusCode: status, headers });
      onResponse(entry.response);
    };
    return outgoing;
  };
  return { seen, request };
}
const NO_ROBOTS = Object.freeze({ status: 404 });
function overTheWire(answer, { timeoutMs } = {}) {
  const { seen, request } = wire((url, outgoing) => (url.pathname === "/robots.txt" ? NO_ROBOTS : answer(url, outgoing)));
  const fetcher = createFetcher({ fetch: createTransport({ request }), lookup: async () => [PUBLIC], clock: fakeClock(), timeoutMs });
  return { seen, get: (p = "/a") => fetcher.get(`https://h.example${p}`) };
}
const turn = () => new Promise((resolve) => setImmediate(resolve));

for (const [name, location, target] of [
  ["a loopback address", "http://127.0.0.1/x", "127.0.0.1"],
  ["a name that resolves to a private address", "http://inside.example/x", "inside.example"],
]) {
  test(`redirect to ${name}: the source is unread redirect, and the target is neither asked nor looked up`, async () => {
    const answer = (url) => {
      if (url.pathname === "/robots.txt") return NO_ROBOTS;
      return url.hostname === "feeds.example" ? { status: 302, headers: { location } } : { body: "<rss></rss>" };
    };
    const { seen, request } = wire(answer);
    const followed = [];
    const standIn = async (href, init) => {
      followed.push({ url: new URL(href) });
      const got = answer(new URL(href));
      if (got.status === 302 && init.redirect !== "manual") return standIn(got.headers.location, init);
      return new Response(got.body ?? "", { status: got.status ?? 200, headers: got.headers });
    };
    const lookups = [];
    const lookup = async (host) => {
      lookups.push(host);
      return host === "inside.example" ? [{ address: "10.0.0.7", family: 4 }] : [PUBLIC];
    };
    const fetch = createTransport ? createTransport({ request }) : standIn;
    const run = await collect(["--source", "rss", "--feed", "https://feeds.example/f"], { net: { fetch, lookup, clock: fakeClock(), calls: [] } });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(tally(run, "rss").unread_reasons, { redirect: 1 });
    assert.deepEqual(
      (createTransport ? seen : followed).map((r) => r.url.href),
      ["https://feeds.example/robots.txt", "https://feeds.example/f"],
    );
    assert.ok(!lookups.includes(target), lookups.join());
  });
}

test("the default transport: an endless answer is too_large and is not read whole", async () => {
  let pushed = 0;
  const body = new Readable({
    read() {
      pushed += 64 * 1024;
      this.push(Buffer.alloc(64 * 1024, "a"));
    },
  });
  const net = overTheWire(() => ({ body }));
  assert.deepEqual(await net.get(), { reason: "too_large" });
  await turn();
  assert.ok(body.destroyed);
  assert.ok(pushed < 4 * 1024 * 1024, String(pushed));
});

test("the default transport: an answer that declares a length over the limit is too_large and is closed", async () => {
  const body = new Readable({ read() {} });
  const net = overTheWire(() => ({ headers: { "content-length": String(3 * 1024 * 1024) }, body }));
  assert.deepEqual(await net.get(), { reason: "too_large" });
  await turn();
  assert.ok(body.destroyed);
});

test("the default transport: the size limit counts unpacked bytes, and a small packed answer is not unpacked whole", async () => {
  const member = zlib.gzipSync(Buffer.alloc(1024 * 1024, "a"));
  const total = 64 * 1024 * 1024;
  assert.ok(member.length < 16 * 1024);
  let at = 0;
  const body = new Readable({
    read() {
      if (at >= total) return this.push(null);
      at += member.length;
      this.push(member);
    },
  });
  const net = overTheWire(() => ({ headers: { "content-encoding": "gzip" }, body }));
  assert.deepEqual(await net.get(), { reason: "too_large" });
  await turn();
  assert.ok(at < total / 8, `${at} of ${total}`);
  assert.ok(body.destroyed);
});

test("the default transport: data that does not unpack, or an encoding it does not open, is unread and the run goes on", async () => {
  const cut = zlib.gzipSync("some words").subarray(0, 12);
  for (const [encoding, body] of [["gzip", "not packed"], ["deflate", "not packed"], ["br", "not packed"], ["gzip", cut], ["zstd", "x"], ["gzip, br", "x"], ["constructor", "x"]]) {
    const net = overTheWire((url) => (url.pathname === "/a" ? { headers: { "content-encoding": encoding }, body } : { body: "fine" }));
    assert.deepEqual(await net.get(), { reason: "network_error" }, encoding);
    assert.deepEqual(await net.get("/b"), { text: "fine" }, encoding);
  }
  const plain = overTheWire(() => ({ headers: { "content-encoding": "identity" }, body: "fine" }));
  assert.deepEqual(await plain.get(), { text: "fine" });
  const { request } = wire(() => ({ headers: { "content-encoding": "zstd" }, body: "x" }));
  const fetcher = createFetcher({ fetch: createTransport({ request }), lookup: async () => [PUBLIC], clock: fakeClock() });
  assert.deepEqual(await fetcher.get("https://h.example/a"), { reason: "robots_unavailable" });
});

test("a plain http feed is unread plain_http, with no lookup and no request for its host", async () => {
  const net = network((url) => (url.pathname === "/f" ? reply("<rss></rss>") : undefined));
  const run = await collect(["--source", "rss", "--feed", "http://plain.example/f", "--feed", "https://feeds.example/f"], { net });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(tally(run, "rss").unread_reasons, { plain_http: 1 });
  assert.deepEqual(net.lookups, ["feeds.example"]);
  assert.deepEqual(net.calls.map((c) => c.url.href), ["https://feeds.example/robots.txt", "https://feeds.example/f"]);
});

test("the default transport: a redirect or an error status in an encoding it does not open keeps its status, and a 200 is unread", async () => {
  for (const [status, reason] of [[302, "redirect"], [429, "http_429"], [200, "network_error"]]) {
    const body = new Readable({ read() {} });
    const net = overTheWire(() => ({ status, headers: { "content-encoding": "zstd", location: "https://other.example/x" }, body }));
    assert.deepEqual(await net.get(), { reason }, String(status));
    assert.ok(body.destroyed, String(status));
    assert.deepEqual(net.seen.map((r) => r.url.href), ["https://h.example/robots.txt", "https://h.example/a"], String(status));
  }
});

test("the default transport: the declared length of a packed answer is not held against the size limit", async () => {
  const net = overTheWire(() => ({ headers: { "content-encoding": "gzip", "content-length": "3000000" }, body: zlib.gzipSync("some words") }));
  assert.deepEqual(await net.get(), { text: "some words" });
});

test("the default transport: a request that never answers, and a body that stops, end unread timeout", async () => {
  const silent = overTheWire(() => undefined, { timeoutMs: 20 });
  assert.deepEqual(await silent.get(), { reason: "timeout" });
  assert.equal(silent.seen.at(-1).options.timeout, 20);
  assert.ok(silent.seen.at(-1).options.signal.aborted);
  const stalled = overTheWire(() => ({ body: new Readable({ read() {} }) }), { timeoutMs: 20 });
  assert.deepEqual(await stalled.get(), { reason: "timeout" });
});

test("the default transport: a socket timeout destroys the request and is unread timeout", async () => {
  const net = overTheWire((url, outgoing) => void setImmediate(() => outgoing.emit("timeout")));
  assert.deepEqual(await net.get(), { reason: "timeout" });
  assert.ok(net.seen.at(-1).outgoing.destroyed);
});

test("robots.txt: only spaces and tabs are trimmed from an Allow or Disallow value", () => {
  const allows = (text, p) => robotsAllows(parseRobots(text).rules, new URL(`https://h.example${p}`));
  assert.equal(allows("User-agent: *\nDisallow: /\nAllow: /x\u00a0", "/x/page"), false);
  assert.equal(allows("User-agent: *\nDisallow: /a\u3000", "/a/b"), true);
  assert.equal(allows("User-agent: *\nDisallow: /a\u3000", "/a%E3%80%80"), false);
  assert.equal(allows("User-agent: *\nDisallow: \t /b \t ", "/b/c"), false);
});

test("stackoverflow: a backoff that is not a number is unread bad_backoff, ends the source and does not end the run", async () => {
  const net = stack(() => reply({ items: [], backoff: { valueOf: 1, toString: 1 }, quota_remaining: 10 }));
  const run = await stackRun(net, ["--query", "one"]);
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(tally(run, "stackoverflow"), { channel: "stackoverflow", attempted: 2, read: 0, unread: 2, unread_reasons: { bad_backoff: 2 } });
  assert.equal(asked(net).length, 1);
});

for (const [name, body, timeoutMs] of [
  ["errors on the first read", () => new ReadableStream({ pull: (c) => c.error(new Error("broken")) }), undefined],
  ["never ends", () => new ReadableStream({ start: () => {} }), 20],
]) {
  test(`stackoverflow: a 429 whose body ${name} still ends the source as throttled`, async () => {
    const net = stack(() => new Response(body(), { status: 429 }));
    const run = await collect(["--source", "stackoverflow", "--query", "one"], { net, timeoutMs });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(tally(run, "stackoverflow"), { channel: "stackoverflow", attempted: 2, read: 0, unread: 2, unread_reasons: { throttled: 2 } });
    assert.equal(asked(net).length, 1);
  });
}
