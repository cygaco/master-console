"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const REGISTRY = JSON.parse(fs.readFileSync(path.join(ROOT, "framework", "hooks.registry.json"), "utf8"));

function findings(registry) {
  const out = [];
  for (const h of registry.hooks || []) {
    if (h.enabled === false) continue;
    const regs = h.registrations || [];
    const reason = typeof h.bashOnly === "string" ? h.bashOnly.trim() : "";
    for (const r of regs) {
      if (r.matcher !== "Bash") continue;
      const twin = regs.some((x) => x.event === r.event && x.matcher === "PowerShell");
      if (!twin && !reason) out.push(`${h.id} ${r.event}: registered on Bash with no PowerShell registration and no bashOnly reason`);
    }
  }
  return out;
}

test("every hook on Bash has a PowerShell twin for the same event or a stated Bash-only reason", () => {
  assert.deepStrictEqual(findings(REGISTRY), []);
});

test("the check bites: a Bash hook with neither twin nor reason is reported", () => {
  const copy = JSON.parse(JSON.stringify(REGISTRY));
  const merge = copy.hooks.find((h) => h.id === "merge-guard");
  merge.registrations = merge.registrations.filter((r) => r.matcher !== "PowerShell");
  assert.ok(findings(copy).some((f) => f.startsWith("merge-guard PreToolUse")), findings(copy).join("\n"));
  const gate = copy.hooks.find((h) => h.id === "authorization-gate");
  delete gate.bashOnly;
  assert.ok(findings(copy).some((f) => f.startsWith("authorization-gate")));
  const added = JSON.parse(JSON.stringify(REGISTRY));
  added.hooks.push({ id: "new-guard", script: "scripts/hooks/new-guard.js", enabled: true, registrations: [{ event: "PreToolUse", matcher: "Bash" }] });
  assert.deepStrictEqual(findings(added), ["new-guard PreToolUse: registered on Bash with no PowerShell registration and no bashOnly reason"]);
});

test("the ten guards are registered on PowerShell beside Bash; authorization-gate is Bash-only with its reason", () => {
  const ids = ["merge-guard", "memory-guard", "framework-manifest-guard", "framework-purity-guard", "change-trailer-guard", "path-registry-guard", "ledger-presence-guard", "dispatch-route-guard", "sprint-approval-guard", "version-bump-guard"];
  for (const id of ids) {
    const h = REGISTRY.hooks.find((x) => x.id === id);
    assert.ok(h, id);
    for (const r of h.registrations.filter((x) => x.matcher === "Bash")) {
      assert.ok(h.registrations.some((x) => x.event === r.event && x.matcher === "PowerShell"), `${id} ${r.event}`);
    }
  }
  const gate = REGISTRY.hooks.find((h) => h.id === "authorization-gate");
  assert.ok(!gate.registrations.some((r) => r.matcher === "PowerShell"), "the gate that approves is never registered on PowerShell");
  assert.ok(/approv/i.test(gate.bashOnly), gate.bashOnly);
});

test("the compiled settings carry the PowerShell groups, never the approving gate, and the Bash groups keep it", () => {
  const settings = JSON.parse(fs.readFileSync(path.join(ROOT, ".claude", "settings.json"), "utf8"));
  const names = (event, matcher) => ((settings.hooks[event] || []).filter((g) => g.matcher === matcher).flatMap((g) => g.hooks)).map((x) => [x.command].concat(x.args || []).join(" ")).join(" ");
  const pre = names("PreToolUse", "PowerShell");
  for (const s of ["merge-guard", "memory-guard", "framework-manifest-guard", "framework-purity-guard", "change-trailer-guard", "path-registry-guard", "dispatch-route-guard", "sprint-approval-guard", "version-bump-guard"]) assert.ok(pre.includes(s), `PreToolUse PowerShell has ${s}`);
  assert.ok(names("PostToolUse", "PowerShell").includes("merge-guard"));
  assert.ok(names("PostToolUse", "PowerShell").includes("ledger-presence-guard"));
  assert.ok(!/authorization-gate/.test(pre + names("PostToolUse", "PowerShell")), "no PowerShell registration approves");
  assert.ok(names("PreToolUse", "Bash").includes("authorization-gate"), "Bash keeps its gate");
});
