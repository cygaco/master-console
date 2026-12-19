"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const design = require("./design");

const TEMP = [];
test.after(() => { for (const d of TEMP) fs.rmSync(d, { recursive: true, force: true }); });
const put = (root, rel, body) => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };

test("an existing direction is kept on the sprint path: no call, no write, a line saying so", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dir-kept-"));
  TEMP.push(root);
  put(root, "src/app/page.tsx", "export default function P() { return null; }\n");
  put(root, ".claude/project/sprint/active-sprints.yaml", "schema: mc/sprint/active-sprints/v1\nsprints:\n  - id: SP-KEEP-1\n    status: planning\n");
  put(root, ".claude/project/sprint/sprints/SP-KEEP-1/current.yaml", "id: SP-KEEP-1\ntitle: An invented second sprint\n");
  const before = "Direction: the product's own look\n\nTokens: --brand\n\nEND OF DIRECTION\n";
  put(root, "_requirements/01-design-system/DIRECTION.md", before);
  let calls = 0;
  const res = await design.runDesign({ root, sprint: "SP-KEEP-1", runner: async () => { calls++; return { status: 0, stdout: JSON.stringify({ ok: true, provider: "openai", model: "m", output: "New look\nEND OF DIRECTION" }) }; } });
  assert.strictEqual(calls, 0, "no design call");
  assert.strictEqual(fs.readFileSync(path.join(root, "_requirements", "01-design-system", "DIRECTION.md"), "utf8"), before, "the file is unchanged");
  assert.match(String(res && res.line), /kept/i, `the line says the existing direction was kept: ${res && res.line}`);
});
