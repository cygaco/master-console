"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const safefs = require("../hooks/lib/plain/safefs");
const { stopTree } = require("./serve");
const { RECORDS, openSprint, sprintArg } = require("./sprint");

const CHECKOUT = path.resolve(__dirname, "..", "..");
const TIMEOUT_MS = 6 * 60 * 1000;
const PROMPT_CAP = 12000;
const REQUEST_FILE = "_docs/briefs/first-build.md";
const NOT_STARTED = "no first build was started here (no first-build marker), so nothing was started, written or sent";
const NO_REQUEST = "no request file was found, so no call was sent";

function firstBuildStarted(root) {
  try {
    const file = safefs.assertInside(root, ".mc/first-build.json");
    const raw = safefs.readCapped(file, 100000);
    if (raw === null) return false;
    const j = JSON.parse(raw);
    return !!j && typeof j === "object" && !Array.isArray(j);
  } catch {
    return false;
  }
}

function readIf(root, rel, cap = 200000) {
  try { safefs.assertInside(root, rel); return safefs.readCapped(path.join(root, rel), cap) || ""; } catch { return ""; }
}
const one = (v, n) => String(v).replace(/\s+/g, " ").trim().slice(0, n);

function readBaseline(root) {
  const css = readIf(root, "src/app/globals.css");
  const out = [];
  for (const name of ["--brand", "--primary", "--font-sans"]) {
    const m = css.match(new RegExp("(^|[\\s;{])" + name.replace(/-/g, "\\-") + "\\s*:\\s*([^;]+);", "m"));
    if (m) out.push(`${name}: ${one(m[2], 80)}`);
  }
  const widths = css.match(/--[a-z0-9-]*(?:width|max-w|measure)[a-z0-9-]*\s*:\s*[^;]+;/gi) || [];
  for (const w of widths.slice(0, 6)) out.push(one(w.replace(/;$/, ""), 120));
  return out;
}

function layoutAndType(root) {
  const md = readIf(root, "DESIGN_SYSTEM.md", 20000);
  const m = md.match(/^#{1,4}\s*Layout and type[^\n]*\n([\s\S]*?)(?=^#{1,4}\s|\s*$(?![\s\S]))/im);
  return m ? m[1].trim().slice(0, 1800) : "";
}

function buildPrompt(root, brief) {
  const request = brief || readIf(root, REQUEST_FILE).trim() || "(no request file was found)";
  const baseline = readBaseline(root);
  const lt = layoutAndType(root);
  const fv = readIf(root, "_requirements/00-canonical/FIRST_VERSION.md", 20000).trim();
  const parts = [];
  parts.push("You are the design role for a first version of a new product. Write ONE design direction, in our own values, for the builder who will build the product next. You have no tools and need none: everything you need is below.");
  parts.push(`THE REQUEST:\n${request.slice(0, 3000)}`);
  parts.push("THE BASELINE YOU WORK INSIDE (shipped with the scaffold; keep its names, choose the values):\n" +
    "- Stack: Next.js App Router, Tailwind v4, shadcn/ui primitives, Lucide icons.\n" +
    "- Tokens are CSS custom properties in globals.css, light and dark: --background, --foreground, --card, --primary, --primary-foreground, --secondary, --muted, --muted-foreground, --accent, --destructive, --border, --input, --ring, --radius, plus --brand (the hue the primary derives from) and --font-sans.\n" +
    (baseline.length ? "- Values read from this product's globals.css now:\n" + baseline.map((b) => `  ${b}`).join("\n") + "\n" : "") +
    (lt ? `- DESIGN_SYSTEM.md, Layout and type:\n${lt}\n` : ""));
  if (fv) parts.push(`THE FIRST-VERSION RULES (apply the ones that fit this product):\n${fv.slice(0, 2500)}`);
  parts.push([
    "WRITE EXACTLY THESE SECTIONS, in this order, as markdown, at most 110 lines in all:",
    "## Brand\nOne sentence on the feeling, then the --brand hue and why it suits these users.",
    "## Colour tokens\nEach token above with a value for light and for dark, as oklch() values (brand colours inside the token set).",
    "## Type\nThe font family (a system stack or one freely licensed web font), and a type scale of at least five steps with their uses.",
    "## Spacing and shape\nThe spacing step, the radius, the shadow use, the page widths.",
    "## Layout of the main screens\nThe three main screens of THIS product, each under its own ### heading: what sits where at desktop width and how it reflows on a phone, in a few lines.",
    "## States\nEmpty, loading, error, and any warning about something that cannot be undone, with its typed confirmation.",
    "Name which first-version items apply to which screen, in a line.",
    "Do not name or imitate any existing company's product or brand look; use our own values. Do not write code beyond token values. End with the line \"END OF DIRECTION\".",
  ].join("\n"));
  let prompt = parts.join("\n\n");
  if (prompt.length >= PROMPT_CAP) prompt = prompt.slice(0, PROMPT_CAP - 400) + "\n\n[the rest was cut to fit]\n\nEnd with the line \"END OF DIRECTION\".";
  return prompt;
}

function defaultRunner(args, { cwd, timeoutMs, env }) {
  return new Promise((resolve) => {
    let stdout = "";
    let done = false;
    let timedOut = false;
    let child;
    try {
      child = spawn(process.execPath, args, { cwd, ...(env ? { env } : {}), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      return resolve({ status: null, timedOut: false, stdout: "", error: String(e && e.message || e) });
    }
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      finish({ status: null, timedOut: true, stdout });
    }, timeoutMs);
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", () => {});
    child.on("error", (e) => finish({ status: null, timedOut, stdout, error: String(e.message || e) }));
    child.on("close", (code) => finish({ status: code, timedOut, stdout }));
  });
}

function killTree(child) {
  stopTree(child);
}

function parseEnvelope(stdout) {
  const s = String(stdout || "").trim();
  try { return JSON.parse(s); } catch { }
  const i = s.indexOf("{");
  const j = s.lastIndexOf("}");
  if (i >= 0 && j > i) { try { return JSON.parse(s.slice(i, j + 1)); } catch { } }
  return null;
}

function oneLine(s) { return String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, 200); }

function baselineText(root, reason, noCall = false) {
  const b = readBaseline(root);
  const why = noCall ? reason : `no other lab could take the call: ${oneLine(reason) || "no reason printed"}`;
  const lines = [`Direction: the shipped baseline; ${why}`, "", "The baseline values this product starts from (read from src/app/globals.css):", ""];
  if (b.length) for (const x of b) lines.push(`- ${x}`);
  else lines.push("- (globals.css not found; use the scaffold's tokens as shipped)");
  lines.push("- Widths: app area up to 80rem, prose 48rem, forms 28rem.", "- Keep the shipped token names; choose no new fonts (the system stack).");
  return lines.join("\n") + "\n";
}

function updateMarker(root, patch) {
  const rel = ".mc/first-build.json";
  try {
    safefs.assertInside(root, rel);
    const raw = safefs.readCapped(path.join(root, rel), 100000);
    if (raw === null) return;
    safefs.writeAtomic(root, rel, JSON.stringify({ ...JSON.parse(raw), ...patch }, null, 2));
  } catch { }
}

async function runDesign({ root, sprint, runner = defaultRunner, now = () => new Date(), checkout = CHECKOUT } = {}) {
  root = root || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const out = path.join(root, "_requirements", "01-design-system", "DIRECTION.md");
  const inSprint = sprint !== undefined && sprint !== null;
  const records = inSprint ? RECORDS : ".mc/first-build";
  if (!inSprint && !firstBuildStarted(root)) return { notStarted: true, baseline: false, model: "", reason: NOT_STARTED, file: out, line: `design: not run: ${NOT_STARTED}` };
  let brief = "";
  let titleOnly = "";
  if (inSprint) {
    const refused = (why) => ({ refused: true, baseline: false, model: "", reason: why, file: out, line: `design: not run: ${oneLine(why)}` });
    const open = openSprint(root, sprint);
    if (!open.brief) return refused(open.why);
    brief = open.brief;
    if (!open.request) titleOnly = " (the sprint's record holds no request text, so the direction was asked from its title alone)";
    let kept = false;
    try { kept = fs.existsSync(safefs.assertInside(root, "_requirements/01-design-system/DIRECTION.md")); } catch { }
    if (kept) return { kept: true, baseline: false, model: "", reason: "", file: out, line: `design: kept the existing direction (${path.relative(root, out)}); move that file away to ask for a new one` };
    try { safefs.ensureDir(root, records); } catch (e) { return refused(e.message); }
  }
  let reason = "";
  let model = "";
  let text = "";
  let work = "";
  const noRequest = !inSprint && !readIf(root, REQUEST_FILE).trim();
  if (noRequest) reason = NO_REQUEST;
  else try {
    safefs.ensureDir(root, records);
    const ask = buildPrompt(root, brief);
    safefs.writeAtomic(root, `${records}/design-prompt.txt`, ask);
    work = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "mc-design-")));
    const promptFile = path.join(work, "prompt.txt");
    fs.writeFileSync(promptFile, ask, { flag: "wx" });
    const args = [path.join(checkout, "scripts", "dispatch-agent.js"), "design-lead", promptFile, "--own-folder"];
    const res = await runner(args, { cwd: work, env: { ...process.env, CLAUDE_PROJECT_DIR: root }, timeoutMs: TIMEOUT_MS });
    const env = parseEnvelope(res && res.stdout);
    if (res && res.timedOut) reason = "the call timed out after 6 minutes";
    else if (res && res.error && !env) reason = `the call could not start: ${oneLine(res.error)}`;
    else if (!env) reason = `the wrapper printed unparseable output (not JSON), exit ${res && res.status}`;
    else if (res.status === 2) reason = `the walk ended on the Claude entry (exit 2)${env.error ? ": " + oneLine(env.error) : ""}`;
    else if (res.status !== 0 || env.ok !== true) reason = oneLine(env.error || (env.failure && (env.failure.message || env.failure.kind || JSON.stringify(env.failure)))) || `the wrapper exited ${res.status}`;
    else if (!String(env.output || "").trim()) reason = "the answer was empty";
    else {
      model = env.actualModel || env.model || "unknown model";
      text = `Direction: ${env.provider || "unknown"} ${model}, ${now().toISOString()}\n\n${String(env.output).trim()}\n`;
    }
  } catch (e) {
    reason = `the design step hit an error: ${oneLine(e && e.message)}`;
  } finally {
    if (work) try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { }
  }
  const baseline = !text;
  if (baseline) text = baselineText(root, reason, noRequest);
  safefs.ensureDir(root, "_requirements/01-design-system");
  safefs.writeAtomic(root, "_requirements/01-design-system/DIRECTION.md", text);
  if (!inSprint) updateMarker(root, { designAt: now().toISOString(), designBy: baseline ? "baseline" : model });
  const line = (baseline
    ? `design: the shipped baseline (${oneLine(reason)}) -> ${path.relative(root, out)}`
    : `design: ${model} answered -> ${path.relative(root, out)}`) + titleOnly;
  return { baseline, model: baseline ? "baseline" : model, reason, file: out, line };
}

if (require.main === module) {
  runDesign({ sprint: sprintArg(process.argv.slice(2)) }).then((r) => { console.log(r.line); process.exit(0); }, (e) => { console.log(`design: not done (${oneLine(e && e.message)})`); process.exit(0); });
}

module.exports = { firstBuildStarted, buildPrompt, runDesign, readBaseline, parseEnvelope, defaultRunner, baselineText };
