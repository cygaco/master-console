"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const wa = require("./walkaway");
const F = require("./walkaway.fixture");

const NOT_NAMED = "That step is not on the list you named when the walk-away mode was switched on; noted for the closing report.";
const OUTSIDE = "That step is outside what the walk-away mode covers, named or not; noted for the closing report.";
const WRITE = "That write is refused: the walk-away folder is written by its own command and the prompt hook, not by a model's edit or a shell write the guard recognises.";
const line = (why) => `This PowerShell command runs text the guards cannot read (${why}). Run the command itself, written out, so the guards can read it.`;

const psEvent = (fx, command) => ({ hook_event_name: "PreToolUse", tool_name: "PowerShell", session_id: fx.sid, cwd: fx.root, tool_input: { command } });
const decide = (fx, command) => wa.guardDecision(psEvent(fx, command), fx.root);
const priv = (t) => (t.endsWith("/repo") ? "PRIVATE" : "PUBLIC");
function onFx(fn) {
  const fx = F.fixture();
  try {
    F.propose(fx, wa, ["git push origin main"], { visibility: priv });
    wa.onPrompt(F.promptEvent(fx, "OK 1"), fx.root);
    fn(fx);
  } finally { fx.cleanup(); }
}

const EVERYDAY = fs
  .readFileSync(path.join(F.ROOT, "fixtures", "hooks", "shell-command", "everyday-powershell.txt"), "utf8")
  .split(/\r?\n/)
  .filter((l) => l.trim() && !l.startsWith("#"))
  .map((l) => l.replace(/\\n/g, "\n"));

test("precondition: the named step through the Bash tool is taken", () => {
  onFx((fx) => assert.strictEqual(wa.guardDecision(F.bashEvent(fx, "git push origin main"), fx.root), null));
});

test("mode on: a recognised push through the PowerShell tool is refused", () => {
  onFx((fx) => {
    for (const c of ["git push origin feature/x", "GIT.EXE push origin feature/x", "& 'C:\\Program Files\\Git\\cmd\\git.exe' push origin feature/x",
      "Start-Process git -ArgumentList 'push','origin','feature/x'", "cmd /c \"git push origin feature/x\"", "powershell -Command \"git push origin feature/x\"",
      "git status; git push origin feature/x", "iex 'git push origin feature/x'"]) {
      const d = decide(fx, c);
      assert.ok(d && d.deny, `refused: ${c}`);
      assert.strictEqual(d.reason, NOT_NAMED, c);
    }
    assert.strictEqual(F.logRows(fx).at(-1).outcome, "refused-not-named");
  });
});

test("mode on: a named Bash step sent through PowerShell is refused as not named (named steps are Bash-tool commands)", () => {
  onFx((fx) => {
    for (const c of ["git push origin main", "  git push origin main  ", "GIT.EXE push origin main", "& git push origin main"]) {
      const d = decide(fx, c);
      assert.ok(d && d.deny, `refused: ${c}`);
      assert.strictEqual(d.reason, NOT_NAMED, c);
    }
    assert.strictEqual(wa.guardDecision(F.bashEvent(fx, "git push origin main"), fx.root), null, "through Bash it is still taken");
  });
});

test("mode on: a force push through PowerShell gets the outside reason", () => {
  onFx((fx) => {
    const d = decide(fx, "GIT.EXE push --force origin feature/x");
    assert.ok(d && d.deny);
    assert.strictEqual(d.reason, OUTSIDE);
  });
});

test("mode on: text the guard cannot read is refused with the plain line", () => {
  onFx((fx) => {
    const cases = [["iex $x", "Invoke-Expression of text that is not written out"], ["$x | iex", "Invoke-Expression of text that is not written out"],
      ["powershell -NoProfile -EncodedCommand AAAA", "an encoded command"], ["pwsh -e AAAA", "an encoded command"], ["& ([ScriptBlock]::Create($x))", "[ScriptBlock]::Create"],
      ["Start-Process powershell -ArgumentList '-enc','AAAA'", "an encoded command"], ["& ('gi'+'t') push origin main", "a program the text does not name"],
      ["& (Get-Command git) push origin main", "a program the text does not name"], ["& $g push origin main", "a program the text does not name"]];
    for (const [c, why] of cases) {
      const d = decide(fx, c);
      assert.ok(d && d.deny, `refused: ${c}`);
      assert.strictEqual(d.reason, line(why), c);
    }
  });
});

test("mode off: unreadable text is not this side's to refuse (merge-guard refuses an encoded command itself)", () => {
  const fx = F.fixture();
  try {
    for (const c of ["iex $x", "powershell -enc AAAA", "git push origin main"]) assert.strictEqual(decide(fx, c), null, c);
  } finally { fx.cleanup(); }
});

test("a PowerShell write into the walk-away folder is refused, mode on or off", () => {
  const writes = ["Set-Content -Path .claude\\runtime\\walkaway\\x.json -Value hi", "'x' | Out-File .claude/runtime/walkaway/x.json", "Remove-Item .claude\\runtime\\walkaway\\x.json",
    "Set-Location .claude\\runtime\\walkaway; Add-Content x.json hi", "Copy-Item a.txt .claude\\runtime\\walkaway\\a.txt"];
  const off = F.fixture();
  try {
    for (const c of writes) { const d = decide(off, c); assert.ok(d && d.deny && d.reason === WRITE, `off: ${c}`); }
  } finally { off.cleanup(); }
  onFx((fx) => {
    for (const c of writes) { const d = decide(fx, c); assert.ok(d && d.deny && d.reason === WRITE, `on: ${c}`); }
  });
});

test("mode on: the everyday corpus is not refused", () => {
  onFx((fx) => {
    for (const c of EVERYDAY) assert.strictEqual(decide(fx, c), null, c);
  });
});

test("when the guard itself fails with the mode on, an outward PowerShell command is refused and an ordinary one passes", () => {
  onFx((fx) => {
    const d = wa._guardWithFailure(psEvent(fx, "GIT.EXE push origin main"), fx.root);
    assert.ok(d && d.deny && d.kind === "guard-failure");
    assert.strictEqual(wa._guardWithFailure(psEvent(fx, "Get-ChildItem -Recurse"), fx.root), null);
  });
});

test("Bash events are read exactly as before", () => {
  onFx((fx) => {
    assert.strictEqual(wa.guardDecision({ ...F.bashEvent(fx, "echo hello") }, fx.root), null);
    const d = wa.guardDecision(F.bashEvent(fx, "git push origin feature/x"), fx.root);
    assert.ok(d && d.deny && d.reason === NOT_NAMED);
    assert.strictEqual(wa.guardDecision({ tool_name: "Edit", tool_input: { command: "git push origin feature/x" }, session_id: fx.sid }, fx.root), null);
  });
});

test("mode on: a reader that crashes does not stop the fallback (an outward word is refused, anything else passes)", () => {
  onFx((fx) => {
    const crashing = (command) => {
      let reads = 0;
      const e = { hook_event_name: "PreToolUse", tool_name: "PowerShell", session_id: fx.sid, cwd: fx.root };
      Object.defineProperty(e, "tool_input", { get() { if (++reads <= 2) throw new Error("reader crash"); return { command }; } });
      return e;
    };
    const d = wa.guardDecision(crashing("git push origin feature/x"), fx.root);
    assert.ok(d && d.deny, "an outward word is refused when the reader crashed");
    assert.strictEqual(wa.guardDecision(crashing("Get-ChildItem -Recurse"), fx.root), null);
  });
});
