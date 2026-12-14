"use strict";
const fs = require("fs");
const path = require("path");
const dns = require("dns");
const http = require("http");
const https = require("https");
const net = require("net");
const zlib = require("zlib");
const { Readable, pipeline } = require("stream");
const { execFileSync } = require("child_process");
const { parseArgs } = require("util");

const OUTPUT = "collected-sources.json";
const USER_AGENT = "research-collector/1.0";
const AGENT_TOKEN = "research-collector";
const KEY_ENV = "BRAVE_SEARCH_API_KEY";
const SEARCH_HOST = "api.search.brave.com";
const STACK_HOST = "api.stackexchange.com";
const API_HOSTS = Object.freeze([SEARCH_HOST, STACK_HOST]);

const REFUSED_RANGES = Object.freeze([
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

const MIN_GAP_MS = 1000;
const MAX_CRAWL_DELAY_MS = 30000;
const MAX_BACKOFF_MS = 30000;
const TIMEOUT_MS = 15000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_ROBOTS_BYTES = 500 * 1024;
const MAX_EXCERPT = 2000;
const MAX_URL = 500;
const MAX_WORDS = 120;
const MAX_REPEATS = 5;
const MAX_SEARCH_REQUESTS = 60;
const INBOX_MAX_FILE_BYTES = 64 * 1024;

const CAPS = Object.freeze({ hn: 40, github: 30, discourse: 30, rss: 40, stackoverflow: 30, search: 10, inbox: 50 });
const NO_ADAPTER = Object.freeze(["appstore"]);
const SOURCES = Object.freeze([...Object.keys(CAPS), ...NO_ADAPTER]);

const UNSERVED_DEMAND_PHRASES = Object.freeze([
  "is there a",
  "wish there was",
  "looking for something that",
  "how do I",
  "alternative to",
  "workaround for",
  "doing it manually",
  "struggling with",
  "tired of paying for",
  "worth paying for",
  "regret buying",
  "dealbreaker",
]);
const PHRASES_PER_QUERY = 4;

const SEARCH_SITES = Object.freeze({
  reddit: "reddit.com",
  g2: "g2.com",
  capterra: "capterra.com",
  trustpilot: "trustpilot.com",
  amazon: "amazon.com",
  youtube: "youtube.com",
  producthunt: "producthunt.com",
  yelp: "yelp.com",
});

const USAGE = `usage: node scripts/collect-sources.mjs --run <run-folder> --source <${SOURCES.join(",")}> --topic "<words>" [--query "<words>"]... [--cap <n>] [--inbox <folder>] [--repo <owner/name>] [--feed <url>]... [--site <host>]...`;

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decodeEntities = (s) =>
  s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (whole, name) => {
    if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? whole;
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
const stripTags = (s) => s.replace(/<[^<>]*>/g, " ");
const fromHtml = (s) => decodeEntities(stripTags(s));

const oneLine = (s) =>
  s
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\p{Cf}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
const truncate = (s, max = MAX_EXCERPT) => [...s].slice(0, max).join("").trim();

const SCREEN = [
  [/[^\s@<>()]{1,100}@[^\s@<>()]{1,190}\.[^\s@<>().,;:!?]{1,24}/gu, "[email]"],
  [/\b[a-z][a-z0-9+.-]{1,20}:\/\/\S+/gi, "[link]"],
  [/\bwww\.\S+/gi, "[link]"],
  [/\b(?:[a-z0-9-]{1,63}\.){1,5}(?:com|net|org|io|co|ai|app|dev|me|ly|gg|xyz|info|biz|us|uk|de|ca|au|fr|tv|shop|store|link)\b(?:\/\S*)?/gi, "[link]"],
  [/@[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,60}/gu, "[handle]"],
  [/(?<![\p{L}\p{N}])u\/[A-Za-z0-9_-]{3,20}/gu, "[handle]"],
  [/\+?\(?\p{Nd}(?:[^\p{L}\p{Nd}]{0,3}\p{Nd}){6,}/gu, "[phone]"],
];
const screen = (s) => SCREEN.reduce((text, [shape, mark]) => text.replace(shape, mark), s.normalize("NFKC"));

const hostOf = (url) => url.hostname.toLowerCase().replace(/\.+$/, "");
const isReddit = (host) => ["reddit.com", "redd.it"].some((d) => host === d || host.endsWith(`.${d}`));

const normalizePath = (s) =>
  s.replace(/%([0-9a-f]{2})/gi, (whole, hex) => {
    const char = String.fromCharCode(parseInt(hex, 16));
    return /[A-Za-z0-9._~-]/.test(char) ? char : whole.toUpperCase();
  });

const encodePattern = (s) => s.toWellFormed().replace(/[^\x20-\x7e]+/g, (run) => encodeURIComponent(run));

function robotsMatch(pattern, target) {
  const anchored = pattern.endsWith("$");
  const parts = normalizePath(anchored ? pattern.slice(0, -1) : pattern).split("*");
  if (!target.startsWith(parts[0])) return false;
  let at = parts[0].length;
  if (parts.length === 1) return !anchored || at === target.length;
  const last = parts.length - 1;
  for (let i = 1; i <= last; i++) {
    if (anchored && i === last) return target.length - parts[i].length >= at && target.endsWith(parts[i]);
    const found = target.indexOf(parts[i], at);
    if (found < 0) return false;
    at = found + parts[i].length;
  }
  return true;
}

function parseRobots(text) {
  const groups = [];
  let group = null;
  let naming = false;
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.split("#")[0];
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const rule = field === "allow" || field === "disallow";
    const value = rule ? line.slice(colon + 1).replace(/^[ \t]+|(?<![ \t])[ \t]+$/g, "") : line.slice(colon + 1).trim();
    if (field === "user-agent") {
      if (!naming) groups.push((group = { agents: [], rules: [], delayMs: 0 }));
      group.agents.push(value.toLowerCase());
      naming = true;
    } else if (field === "allow" || field === "disallow" || field === "crawl-delay") {
      naming = false;
      if (!group) continue;
      if (field === "crawl-delay") group.delayMs = Math.max(group.delayMs, (Number(value) || 0) * 1000);
      else if (value) group.rules.push({ allow: field === "allow", pattern: encodePattern(value) });
    }
  }
  let chosen = groups.filter((g) => g.agents.some((a) => a === AGENT_TOKEN));
  if (!chosen.length) chosen = groups.filter((g) => g.agents.includes("*"));
  return { rules: chosen.flatMap((g) => g.rules), delayMs: Math.max(0, ...chosen.map((g) => g.delayMs)) };
}

function robotsAllows(rules, url) {
  const target = normalizePath(url.pathname + url.search);
  let best = { length: -1, allow: true };
  for (const { allow, pattern } of rules) {
    if (!robotsMatch(pattern, target)) continue;
    const { length } = normalizePath(pattern);
    if (length > best.length || (length === best.length && allow)) best = { length, allow };
  }
  return best.allow;
}

const refused = new net.BlockList();
for (const range of REFUSED_RANGES) {
  const [address, bits] = range.split("/");
  refused.addSubnet(address, Number(bits), `ipv${net.isIP(address)}`);
}
const isRefused = (address) => refused.check(address.split("%")[0], `ipv${net.isIP(address)}`);
const unbracket = (host) => host.replace(/^\[|\]$/g, "");
const realLookup = (host) => dns.promises.lookup(host, { all: true, verbatim: true });

const ACCEPT_ENCODING = "gzip, deflate, br";
const DECODERS = { gzip: zlib.createGunzip, "x-gzip": zlib.createGunzip, deflate: zlib.createInflate, br: zlib.createBrotliDecompress };

function responseOf(res) {
  const header = (name) => {
    const value = res.headers[name.toLowerCase()];
    return value === undefined ? null : [value].flat().join(", ");
  };
  const encoding = (header("content-encoding") || "").trim().toLowerCase();
  const packed = encoding !== "" && encoding !== "identity";
  const answer = (body) => ({
    status: res.statusCode,
    headers: { get: (name) => (packed && name.toLowerCase() === "content-length" ? null : header(name)) },
    body,
    redirected: false,
    type: "basic",
  });
  if (packed && !Object.hasOwn(DECODERS, encoding)) {
    if (res.statusCode === 200) throw new Error("unknown content encoding");
    res.destroy();
    return answer(null);
  }
  return answer(Readable.toWeb(packed ? pipeline(res, DECODERS[encoding](), () => {}) : res));
}

function createTransport({ request } = {}) {
  return async function transport(href, { headers, signal, pinned, timeoutMs } = {}) {
    const family = net.isIP(pinned?.address ?? "");
    if (!family) throw new Error("no pinned address");
    const url = new URL(href);
    const lookup = (name, options, callback) =>
      options?.all ? callback(null, [{ address: pinned.address, family }]) : callback(null, pinned.address, family);
    const options = { method: "GET", headers: { ...headers, "accept-encoding": ACCEPT_ENCODING }, agent: false, signal, lookup };
    if (timeoutMs) options.timeout = timeoutMs;
    const name = unbracket(hostOf(url));
    if (url.protocol === "https:" && !net.isIP(name)) options.servername = name;
    const send = request || (url.protocol === "https:" ? https.request : http.request);
    return new Promise((resolve, reject) => {
      let incoming;
      const outgoing = send(url, options, (res) => {
        incoming = res;        try {
          resolve(responseOf(res));
        } catch (e) {
          res.destroy();
          reject(e);
        }
      });
      outgoing.on("error", reject);
      outgoing.on("timeout", () => {
        const late = Object.assign(new Error("timeout"), { code: "ETIMEDOUT" });
        incoming?.destroy(late);
        outgoing.destroy(late);
      });
      outgoing.end();
    });
  };
}

const realClock = {
  now: () => performance.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  date: () => new Date(),
};

async function readBody(response, maxBytes, aborted) {
  if (Number(response.headers.get("content-length")) > maxBytes) {
    response.body?.cancel().catch(() => {});
    return { reason: "too_large" };
  }
  if (!response.body) return { text: "" };
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), aborted]);
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) return { reason: "too_large" };
      chunks.push(value);
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return { text: Buffer.concat(chunks).toString("utf8") };
}

function createFetcher({ fetch, lookup = realLookup, clock, key, timeoutMs = TIMEOUT_MS }) {
  const lastStart = new Map();
  const robots = new Map();
  const heldUntil = new Map();
  const stopped = new Set();
  const throttled = new Set();
  const addresses = new Map();

  async function resolveHost(host) {
    let timer;
    const late = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    });
    try {
      const found = await Promise.race([lookup(host), late]);
      if (!found.length || !found.every((a) => net.isIP(a.address))) return { reason: "dns_error" };
      if (found.some((a) => isRefused(a.address))) return { reason: "private_address" };
      return { pinned: { address: found[0].address, family: net.isIP(found[0].address) } };
    } catch {
      return { reason: "dns_error" };
    } finally {
      clearTimeout(timer);
    }
  }

  function addressOf(url) {
    const host = unbracket(hostOf(url));
    if (!addresses.has(host)) {
      const family = net.isIP(host);
      if (!family) addresses.set(host, resolveHost(host));
      else addresses.set(host, isRefused(host) ? { reason: "private_address" } : { pinned: { address: host, family } });
    }
    return addresses.get(host);
  }

  async function send(url, pinned, maxBytes, { accept, search, errorBody, gapMs = MIN_GAP_MS }) {
    const host = hostOf(url);
    const due = Math.max(heldUntil.get(host) ?? 0, lastStart.has(host) ? lastStart.get(host) + Math.max(MIN_GAP_MS, gapMs) : 0);
    while (clock.now() < due) await clock.sleep(due - clock.now());
    lastStart.set(host, clock.now());
    const headers = { "user-agent": USER_AGENT, accept };
    if (search && key && host === SEARCH_HOST && url.protocol === "https:") headers["x-subscription-token"] = key;
    const controller = new AbortController();
    let timer;
    const aborted = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("timeout"));
      }, timeoutMs);
    });
    aborted.catch(() => {});
    try {
      const response = await Promise.race([
        fetch(url.href, { method: "GET", headers, redirect: "manual", credentials: "omit", signal: controller.signal, pinned, timeoutMs }),
        aborted,
      ]);
      const { status } = response;
      if ((status >= 300 && status < 400) || response.redirected || response.type === "opaqueredirect") {
        response.body?.cancel().catch(() => {});
        return { status, reason: "redirect" };
      }
      if (status !== 200) {
        if (errorBody) {
          const reason = `http_${Number(status)}`;
          try {
            return { status, reason, text: (await readBody(response, maxBytes, aborted)).text };
          } catch {
            return { status, reason };
          }
        }
        response.body?.cancel().catch(() => {});
        return { status, reason: `http_${Number(status)}` };
      }
      return { status, ...(await readBody(response, maxBytes, aborted)) };
    } catch (e) {
      return { reason: controller.signal.aborted || e?.code === "ETIMEDOUT" ? "timeout" : "network_error" };
    } finally {
      clearTimeout(timer);
    }
  }

  async function robotsFor(url, pinned) {
    if (!robots.has(url.origin)) {
      const answer = await send(new URL("/robots.txt", url.origin), pinned, MAX_ROBOTS_BYTES, { accept: "text/plain" });
      const apiHost = API_HOSTS.includes(hostOf(url));
      if (apiHost && answer.status === 429) throttled.add(hostOf(url));
      const gatewayError = apiHost && answer.status >= 400 && answer.status < 500 && answer.status !== 429;
      if (answer.status === 404 || gatewayError) robots.set(url.origin, { rules: [], delayMs: 0 });
      else if (answer.text === undefined) robots.set(url.origin, null);
      else robots.set(url.origin, parseRobots(answer.text));
    }
    return robots.get(url.origin);
  }

  async function get(address, { accept = "application/json", search = false, errorBody = false } = {}) {
    let url;
    try {
      url = new URL(address);
    } catch {
      return { reason: "bad_url" };
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return { reason: "bad_url" };
    if (url.username || url.password) return { reason: "url_has_credentials" };
    if (isReddit(hostOf(url))) return { reason: "reddit_refused" };
    if (stopped.has(hostOf(url))) return { reason: "backoff_too_long" };
    if (throttled.has(hostOf(url))) return { reason: "throttled" };
    const { pinned, reason } = await addressOf(url);
    if (reason) return { reason };
    const rules = await robotsFor(url, pinned);
    if (throttled.has(hostOf(url))) return { reason: "throttled" };
    if (!rules) return { reason: "robots_unavailable" };
    if (!robotsAllows(rules.rules, url)) return { reason: "robots_disallowed" };
    if (rules.delayMs > MAX_CRAWL_DELAY_MS) return { reason: "crawl_delay_too_long" };
    const answer = await send(url, pinned, MAX_RESPONSE_BYTES, { accept, search, errorBody, gapMs: rules.delayMs });
    if (!answer.reason) return { text: answer.text };
    return { reason: answer.reason, ...(answer.text !== undefined && { text: answer.text }) };
  }

  function holdOff(host, ms) {
    if (ms > MAX_BACKOFF_MS) stopped.add(host);
    heldUntil.set(host, Math.max(heldUntil.get(host) ?? 0, clock.now() + ms));
  }

  return { get, holdOff };
}

function createStore({ retrieved, key }) {
  const items = [];
  const tallies = new Map();
  const seen = new Set();
  const scrub = (s) => (key ? s.split(key).join("[removed]") : s);
  const tally = (channel) => {
    if (!tallies.has(channel)) tallies.set(channel, { channel, attempted: 0, read: 0, unread: 0, unread_reasons: {} });
    return tallies.get(channel);
  };
  const unread = (channel, reason) => {
    const t = tally(channel);
    t.attempted++;
    t.unread++;
    t.unread_reasons[reason] = (t.unread_reasons[reason] || 0) + 1;
  };
  const add = (channel, cap, { url, text, group = "general", status, inbox = false }) => {
    const t = tally(channel);
    if (t.read >= cap) return false;
    const excerpt = truncate(scrub(oneLine(text)));
    let address = "";
    if (!inbox) {
      try {
        const parsed = new URL(url);
        if (parsed.protocol === "https:" || parsed.protocol === "http:") address = scrub(parsed.href);
      } catch {
      }
      if (!address || address.length > MAX_URL) {
        unread(channel, "bad_url");
        return true;
      }
      if (seen.has(`${channel} ${address}`)) return true;
      seen.add(`${channel} ${address}`);
    }
    if (!excerpt) {
      unread(channel, inbox ? "empty_file" : "empty_text");
      return true;
    }
    items.push({
      id: `C${items.length + 1}`,
      channel,
      url: address,
      retrieved,
      excerpt,
      rating_bucket: "unrated",
      sampling_group: group,
      verification_status: status,
    });
    t.attempted++;
    t.read++;
    return t.read < cap;
  };
  return { items, tallies, tally, unread, add, scrub };
}

const json = (text) => {
  try {
    const data = JSON.parse(text);
    return data !== null && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
};
const str = (v) => (typeof v === "string" ? v.slice(0, 20000) : "");

async function request({ fetcher, store }, channel, url, parse, options) {
  const answer = await fetcher.get(url, options);
  if (answer.reason) return store.unread(channel, answer.reason);
  let entries;
  try {
    entries = parse(answer.text);
  } catch {
    entries = null;
  }
  if (!entries) return store.unread(channel, "bad_response");
  store.tally(channel);
  for (const entry of entries) if (!store.add(channel, options.cap, entry)) break;
}

const terms = (input) => [{ words: input.topic, group: "general" }, ...input.queries.map((words) => ({ words, group: "targeted" }))];
const share = (cap, requests) => Math.max(1, Math.ceil(cap / requests));

async function hn(run) {
  const { input, caps, store } = run;
  const queries = terms(input);
  for (const { words, group } of queries) {
    if (store.tally("hn").read >= caps.hn) break;
    const url = new URL("https://hn.algolia.com/api/v1/search");
    url.search = new URLSearchParams({ query: words, tags: "(story,comment)", hitsPerPage: String(share(caps.hn, queries.length)) });
    await request(run, "hn", url, (text) => {
      const hits = json(text)?.hits;
      if (!Array.isArray(hits)) return null;
      return hits
        .filter((h) => /^[0-9]{1,12}$/.test(h?.objectID))
        .map((h) => ({
          url: `https://news.ycombinator.com/item?id=${h.objectID}`,
          text: fromHtml(str(h.comment_text) || [str(h.title), str(h.story_text)].join(" ")),
          group,
          status: "original_read",
        }));
    }, { cap: caps.hn });
  }
}

async function github(run) {
  const { input, caps, store } = run;
  const queries = terms(input);
  for (const { words, group } of queries) {
    if (store.tally("github").read >= caps.github) break;
    const url = new URL("https://api.github.com/search/issues");
    const q = [words, input.repo ? `repo:${input.repo}` : "", "is:issue"].filter(Boolean).join(" ");
    url.search = new URLSearchParams({ q, sort: "created", order: "desc", per_page: String(share(caps.github, queries.length)) });
    await request(run, "github", url, (text) => {
      const items = json(text)?.items;
      if (!Array.isArray(items)) return null;
      return items.map((i) => ({ url: str(i?.html_url), text: [str(i?.title), str(i?.body)].join(" "), group, status: "original_read" }));
    }, { cap: caps.github });
  }
}

async function discourse(run) {
  const { input, caps, store } = run;
  if (!input.sites.length) return store.unread("discourse", "missing_input");
  const queries = terms(input);
  for (const host of input.sites) {
    for (const { words, group } of queries) {
      if (store.tally("discourse").read >= caps.discourse) return;
      const url = new URL(`https://${host}/search.json`);
      url.search = new URLSearchParams({ q: words });
      await request(run, "discourse", url, (text) => {
        const data = json(text);
        if (!data || !(Array.isArray(data.posts) || data.grouped_search_result)) return null;
        if (data.posts !== undefined && !Array.isArray(data.posts)) return null;
        const slugs = new Map((Array.isArray(data.topics) ? data.topics : []).map((t) => [t?.id, str(t?.slug)]));
        return (data.posts || [])
          .filter((p) => Number.isInteger(p?.topic_id) && Number.isInteger(p?.post_number))
          .slice(0, share(caps.discourse, queries.length * input.sites.length))
          .map((p) => ({
            url: `https://${host}/t/${encodeURIComponent(slugs.get(p.topic_id) || "topic")}/${p.topic_id}/${p.post_number}`,
            text: fromHtml(str(p.blurb)),
            group,
            status: "search_snippet",
          }));
      }, { cap: caps.discourse });
    }
  }
}

function elements(xml, tag, limit) {
  const found = [];
  const open = `<${tag}`;
  let at = 0;
  while (found.length < limit) {
    const start = xml.indexOf(open, at);
    if (start < 0) break;
    const next = xml[start + open.length];
    const end = xml.indexOf(">", start);
    if (end < 0) break;
    at = end + 1;
    if (!(next === ">" || next === "/" || /\s/.test(next))) continue;
    const attributes = xml.slice(start + open.length, end);
    if (attributes.endsWith("/")) {
      found.push({ attributes, body: "" });
      continue;
    }
    const close = xml.indexOf(`</${tag}>`, at);
    if (close < 0) break;
    found.push({ attributes, body: xml.slice(at, close) });
    at = close + tag.length + 3;
  }
  return found;
}
const unwrap = (s) => {
  const t = s.trim();
  return t.startsWith("<![CDATA[") && t.endsWith("]]>") ? t.slice(9, -3) : decodeEntities(t);
};
const first = (xml, ...tags) => {
  for (const tag of tags) {
    const [hit] = elements(xml, tag, 1);
    if (hit?.body) return unwrap(hit.body).slice(0, 20000);
  }
  return "";
};

function parseFeed(text) {
  if (!/<(rss|feed|rdf:RDF)[\s>]/.test(text)) return null;
  const blocks = [...elements(text, "item", 200), ...elements(text, "entry", 200)];
  return blocks.map(({ body }) => {
    let link = first(body, "link");
    if (!link) {
      const links = elements(body, "link", 10).map((l) => l.attributes);
      const chosen = links.find((a) => /rel=["']alternate["']/.test(a)) || links.find((a) => !/rel=/.test(a)) || "";
      link = decodeEntities(/href=["']([^"']{1,600})["']/.exec(chosen)?.[1] || "");
    }
    const content = first(body, "content:encoded", "content", "description", "summary");
    return { url: link.trim(), text: `${fromHtml(first(body, "title"))} ${fromHtml(content)}`, status: "original_read" };
  });
}

async function rss(run) {
  const { input, caps, store } = run;
  if (!input.feeds.length) return store.unread("rss", "missing_input");
  for (const feed of input.feeds) {
    if (store.tally("rss").read >= caps.rss) return;
    if (URL.canParse(feed) && new URL(feed).protocol === "http:") {
      store.unread("rss", "plain_http");
      continue;
    }
    await request(run, "rss", feed, (text) => {
      const entries = parseFeed(text);
      return entries && entries.slice(0, share(caps.rss, input.feeds.length));
    }, { accept: "application/rss+xml, application/atom+xml, application/xml, text/xml", cap: caps.rss });
  }
}

async function stackoverflow({ input, caps, store, fetcher }) {
  const channel = "stackoverflow";
  const queries = terms(input);
  const pagesize = String(share(caps.stackoverflow, queries.length));
  let ended = "";
  for (const { words, group } of queries) {
    if (ended) {
      store.unread(channel, ended);
      continue;
    }
    if (store.tally(channel).read >= caps.stackoverflow) break;
    const url = new URL(`https://${STACK_HOST}/2.3/search/advanced`);
    url.search = new URLSearchParams({ q: words, site: "stackoverflow", order: "desc", sort: "relevance", filter: "withbody", pagesize });
    const answer = await fetcher.get(url, { errorBody: true });
    const data = answer.text === undefined ? null : json(answer.text);
    const backoff = data?.backoff;
    if (typeof backoff === "number" && backoff > 0) fetcher.holdOff(STACK_HOST, backoff * 1000);
    const throttled = Boolean(answer.reason) && (data?.error_name === "throttle_violation" || ["http_429", "throttled"].includes(answer.reason));
    const badBackoff = backoff !== undefined && typeof backoff !== "number";
    if (throttled || badBackoff) {
      ended = throttled ? "throttled" : "bad_backoff";
      store.unread(channel, ended);
      continue;
    }
    if (answer.reason) {
      store.unread(channel, answer.reason);
      continue;
    }
    if (!Array.isArray(data?.items)) {
      store.unread(channel, "bad_response");
      continue;
    }
    if (data.quota_remaining === 0) {
      ended = "daily_quota_used";
      if (!data.items.length) store.unread(channel, ended);
    }
    for (const item of data.items) {
      const entry = { url: str(item?.link), text: fromHtml(`${str(item?.title)} ${str(item?.body)}`), group, status: "original_read" };
      if (!store.add(channel, caps.stackoverflow, entry)) break;
    }
  }
}

function searchTargets(sites) {
  const targets = new Map(Object.entries(SEARCH_SITES));
  for (const host of sites) {
    if (![...targets.values()].includes(host)) targets.set(host.replace(/[^a-z0-9_-]/g, "-").slice(0, 40), host);
  }
  return targets;
}

function searchQueries(input, host) {
  const queries = [];
  for (let i = 0; i < UNSERVED_DEMAND_PHRASES.length; i += PHRASES_PER_QUERY) {
    const any = UNSERVED_DEMAND_PHRASES.slice(i, i + PHRASES_PER_QUERY).map((p) => `"${p}"`).join(" OR ");
    queries.push({ q: `site:${host} ${input.topic} (${any})`, group: "targeted" });
  }
  for (const words of input.queries) queries.push({ q: `site:${host} ${words}`, group: "targeted" });
  return queries;
}

async function search(run) {
  const { input, caps, store, key } = run;
  const targets = searchTargets(input.sites);
  if (!key) {
    for (const channel of targets.keys()) store.unread(channel, "no_key");
    return;
  }
  let sent = 0;
  const plans = [...targets].map(([channel, host]) => ({ channel, queries: searchQueries(input, host) }));
  for (let i = 0; plans.some((p) => i < p.queries.length); i++) {
    for (const { channel, queries } of plans) {
      if (i >= queries.length || store.tally(channel).read >= caps.search) continue;
      if (sent >= MAX_SEARCH_REQUESTS) {
        store.unread(channel, "request_cap");
        continue;
      }
      sent++;
      const { q, group } = queries[i];
      const url = new URL(`https://${SEARCH_HOST}/res/v1/web/search`);
      url.search = new URLSearchParams({ q, count: String(share(caps.search, queries.length)) });
      await request(run, channel, url, (text) => {
        const data = json(text);
        const results = data?.web?.results ?? (data?.type === "search" ? [] : null);
        if (!Array.isArray(results)) return null;
        return results
          .slice(0, share(caps.search, queries.length))
          .map((r) => ({ url: str(r?.url), text: fromHtml(`${str(r?.title)} ${str(r?.description)}`), group, status: "search_snippet" }));
      }, { search: true, cap: caps.search });
    }
  }
}

const IMAGE = /\.(png|jpe?g|gif|webp|bmp|heic|heif|tiff?|avif)$/i;
const TEXT = /\.(txt|md)$/i;

function decodeFile(buffer) {
  const utf16 = buffer[0] === 0xff && buffer[1] === 0xfe ? "utf-16le" : buffer[0] === 0xfe && buffer[1] === 0xff ? "utf-16be" : null;
  const text = new TextDecoder(utf16 || "utf-8").decode(buffer);
  return text.includes("\0") ? null : text;
}

function inbox({ input, caps, store }) {
  let folder;
  let names;
  try {
    folder = fs.realpathSync(path.resolve(input.inbox));
    names = fs.readdirSync(folder).sort();
  } catch {
    return store.unread("inbox", "inbox_unreadable");
  }
  store.tally("inbox");
  let files = 0;
  for (const name of names) {
    try {
      const real = fs.realpathSync(path.join(folder, name));
      if (path.dirname(real) !== folder) {
        store.unread("inbox", "outside_folder");
        continue;
      }
      const stat = fs.statSync(real);
      if (!stat.isFile()) store.unread("inbox", "not_a_file");
      else if (IMAGE.test(name) || IMAGE.test(real)) store.unread("inbox", "image_needs_transcription");
      else if (!TEXT.test(name) || !TEXT.test(real)) store.unread("inbox", "not_text");
      else if (files >= caps.inbox) store.unread("inbox", "file_limit");
      else if (stat.size > INBOX_MAX_FILE_BYTES) store.unread("inbox", "too_large");
      else {
        files++;
        const text = decodeFile(fs.readFileSync(real));
        if (text === null) store.unread("inbox", "not_text");
        else {
          const status = /\.screenshot\.txt$/i.test(name) ? "screenshot_read" : "operator_note";
          store.add("inbox", caps.inbox, { text: screen(oneLine(text)), status, inbox: true });
        }
      }
    } catch {
      store.unread("inbox", "unreadable");
    }
  }
}

const ADAPTERS = { hn, github, discourse, rss, stackoverflow, search, inbox };

class Refusal extends Error {}

function parseInput(argv) {
  const one = { type: "string" };
  const many = { type: "string", multiple: true };
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: { run: one, source: one, topic: one, query: many, cap: one, inbox: one, repo: one, feed: many, site: many },
    }));
  } catch {
    throw new Refusal(USAGE);
  }
  const words = (s) => oneLine(s || "");
  const sources = [...new Set((values.source || "").split(",").map((s) => s.trim()).filter(Boolean))];
  const input = {
    run: values.run,
    sources,
    topic: words(values.topic),
    queries: (values.query || []).map(words).filter(Boolean),
    cap: values.cap === undefined ? Infinity : Number(values.cap),
    inbox: values.inbox,
    repo: values.repo,
    feeds: values.feed || [],
    sites: [...new Set((values.site || []).map((s) => s.toLowerCase().replace(/\.+$/, "")))],
  };
  const ok =
    input.run &&
    sources.length &&
    sources.every((s) => SOURCES.includes(s)) &&
    input.topic &&
    [input.topic, ...input.queries].every((w) => w.length <= MAX_WORDS) &&
    [input.queries, input.feeds, input.sites].every((list) => list.length <= MAX_REPEATS) &&
    (values.cap === undefined || /^[1-9][0-9]{0,5}$/.test(values.cap)) &&
    sources.includes("inbox") === Boolean(input.inbox) &&
    (input.repo === undefined || /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(input.repo)) &&
    input.sites.every((h) => h.length <= 253 && /^([a-z0-9-]{1,63}\.)+[a-z][a-z0-9-]{1,62}$/.test(h));
  if (!ok) throw new Refusal(USAGE);
  return input;
}

function runFolder(given) {
  let folder;
  try {
    folder = fs.realpathSync(path.resolve(given));
    if (!fs.statSync(folder).isDirectory()) throw new Error("not a folder");
  } catch {
    throw new Refusal("cannot open the run folder");
  }
  const env = { ...process.env, LC_ALL: "C" };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_CEILING_DIRECTORIES"]) delete env[name];
  const options = { cwd: path.dirname(process.execPath), env, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" };
  try {
    execFileSync("git", ["-C", folder, "rev-parse", "--show-toplevel"], options);
  } catch {
    throw new Refusal("the run folder is not in a git work tree, so nothing was collected");
  }
  try {
    execFileSync("git", ["-C", folder, "-c", "core.fsmonitor=false", "check-ignore", "-q", "--", OUTPUT], options);
  } catch {
    throw new Refusal(`git does not say ${OUTPUT} is ignored in the run folder, so nothing was collected`);
  }
  let exists = true;
  try {
    fs.lstatSync(path.join(folder, OUTPUT));
  } catch (e) {
    exists = e.code !== "ENOENT";
  }
  if (exists) throw new Refusal(`${OUTPUT} already exists in the run folder; it is never overwritten`);
  return folder;
}

async function collect(input, { fetch, lookup, clock, key, timeoutMs }) {
  const collected = clock.date().toISOString();
  const store = createStore({ retrieved: collected.slice(0, 10), key });
  const caps = {};
  for (const name of input.sources) if (CAPS[name]) caps[name] = Math.min(CAPS[name], input.cap);
  const run = { input, caps, store, key, fetcher: createFetcher({ fetch, lookup, clock, key, timeoutMs }) };
  for (const name of input.sources) {
    if (NO_ADAPTER.includes(name)) store.unread(name, "no_adapter");
    else await ADAPTERS[name](run);
  }
  return {
    type: "collected_sources",
    version: 1,
    topic: store.scrub(input.topic),
    collected_at: collected,
    user_agent: USER_AGENT,
    caps,
    items: store.items,
    tallies: [...store.tallies.values()],
  };
}

async function main(argv, deps = {}) {
  const {
    fetch = createTransport(),
    lookup,
    clock = realClock,
    env = process.env,
    out = (s) => process.stdout.write(s),
    err = (s) => process.stderr.write(s),
    timeoutMs,
  } = deps;
  try {
    const input = parseInput(argv);
    const folder = runFolder(input.run);
    const key = (env[KEY_ENV] || "").trim();
    const result = await collect(input, { fetch, lookup, clock, key, timeoutMs });
    runFolder(folder);
    fs.writeFileSync(path.join(folder, OUTPUT), `${JSON.stringify(result, null, 2)}\n`, { flag: "wx" });
    out(`${JSON.stringify(result.tallies, null, 2)}\n`);
    return 0;
  } catch (e) {
    err(`${e instanceof Refusal ? e.message : `the collector failed (${/^[A-Z_]{2,30}$/.test(e?.code) ? e.code : "error"})`}\n`);
    return 2;
  }
}

module.exports = { main, createFetcher, createTransport, parseRobots, robotsAllows, screen, API_HOSTS, REFUSED_RANGES, CAPS, UNSERVED_DEMAND_PHRASES, USER_AGENT, OUTPUT };
