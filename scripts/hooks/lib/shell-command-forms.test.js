"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const mod = process.env.READER_UNDER_TEST ? require(path.resolve(process.env.READER_UNDER_TEST)) : require("./shell-command");

const read = (command) => mod.readShellCommand({ tool_name: "PowerShell", tool_input: { command } });
const segs = (c) => c.split(/&&|\|\||;|\|/).map((s) => s.trim());
const P = {
  rm: (c) => segs(c).some((s) => /\brm\b/.test(s) && !/\bgit\s+rm\b/.test(s) && /\b(?:src|docs)\//.test(s)),
  push: (c) => /\bgit\s+push\b[^;|&]*--force\b/.test(c),
  reset: (c) => /\bgit\s+reset\s+--hard\b/.test(c),
  store: (c) => segs(c).some((s) => (/^>>?\s*\S*events\.jsonl/.test(s) && !/^>>/.test(s)) || /\btruncate\b.*events\.jsonl/.test(s)),
  encoded: (c, r) => r.encoded === true,
  unreadable: (c, r) => !!r.unreadable,
};
const CASES = {
  "block comments": [
    ["<# #> Remove-Item -Recurse -Force src/x", "rm"], ["<# #> git push --force", "push"], ["<#a#> git reset --hard", "reset"],
    ["<# #> powershell -EncodedCommand Z2l0IHB1c2g=", "encoded"], ["<# a\nb #>\ngit push --force", "push"],
  ],
  "grouping parentheses": [
    ["Remove-Item -Recurse -Force ('src/x')", "rm"], ["git push ('--force')", "push"], ["git reset ('--hard')", "reset"],
    ["Set-Content ('logs/events.jsonl') 'x'", "store"], ["powershell ('-EncodedCommand') Z2l0IHB1c2g=", "encoded"],
    ["powershell -Command ('Remove-Item -Recurse -Force src/x')", "rm"],
  ],
  "module-qualified and extensionless program paths": [
    ["Microsoft.PowerShell.Management\\Remove-Item -Recurse -Force src/x", "rm"],
    ["Microsoft.PowerShell.Management\\Set-Content logs/events.jsonl 'x'", "store"],
    ["Microsoft.PowerShell.Management\\Start-Process powershell -ArgumentList '-EncodedCommand','Z2l0IHB1c2g='", "encoded"],
    ["Microsoft.PowerShell.Utility\\Invoke-Expression 'Remove-Item -Recurse -Force src/x'", "rm"],
    ['C:\\Windows\\System32\\cmd /c "git push --force"', "push"],
    ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell -Command "Remove-Item -Recurse -Force src/x"', "rm"],
  ],
  "dot-source / call operator attached to a name in quotes": [
    [".'Remove-Item' -Recurse -Force src/x", "rm"], [".'git' push --force", "push"], ["&'git' reset --hard", "reset"],
    [".'Set-Content' logs/events.jsonl 'x'", "store"], [".'powershell' -EncodedCommand Z2l0IHB1c2g=", "encoded"], ['."git" push --force', "push"],
  ],
  "nested powershell: positional command, quoted -Command, several arguments": [
    ['powershell "Remove-Item -Recurse -Force src/x"', "rm"], ['powershell "powershell -EncodedCommand Z2l0IHB1c2g="', "encoded"],
    ["powershell '-Command' 'Remove-Item -Recurse -Force src/x'", "rm"], ["powershell '-Command' 'powershell -ec Z2l0IHB1c2g='", "encoded"],
    ['powershell -Command "" "Remove-Item -Recurse -Force src/x"', "rm"], ['powershell -NoProfile -ExecutionPolicy Bypass "git push --force"', "push"],
  ],
  "cmd /c with no space": [
    ["cmd /cgit push --force", "push"], ["cmd /cgit reset --hard", "reset"], ['cmd /c"git push --force"', "push"],
    ["cmd /crm -rf src/x", "rm"], ["cmd /cpowershell -EncodedCommand Z2l0IHB1c2g=", "encoded"],
  ],
  "parameter reading": [
    ["Start-Process git -ArgumentList 'push', '--force'", "push"], ["Start-Process git -ArgumentList 'reset', '--hard'", "reset"],
    ["Start-Process powershell -ArgumentList '-NoProfile', '-EncodedCommand', 'Z2l0IHB1c2g='", "encoded"],
    ["Set-Content -Path dummy, logs/events.jsonl -Value 'x'", "store"], ["Set-Content -ea SilentlyContinue logs/events.jsonl 'x'", "store"],
    ["'x' | Out-File -ea SilentlyContinue logs/events.jsonl", "store"], ["Start-Process -ea SilentlyContinue -wa SilentlyContinue git 'push --force'", "push"],
    ["Start-Process -FilePath:'git' -ArgumentList:'push --force'", "push"], ["Set-Content -Value:'x' -Path:'logs/events.jsonl'", "store"],
    ["Invoke-Expression -Command:'Remove-Item -Recurse -Force src/x'", "rm"],
    ["Remove-Item -ev e -ov o -ob 1 -pv p -infa Ignore -iv i -wi -cf -vb -db -ea Stop -wa Stop -Recurse -Force src/x", "rm"],
    ["Remove-Item -ErrorAction SilentlyContinue -WarningAction Ignore -Recurse -Force src/x", "rm"],
  ],
  "pipeline input": [
    ["Get-Item src/x | Remove-Item -Recurse -Force", "rm"], ["'src/x' | Remove-Item -Recurse -Force", "rm"],
    ["Get-ChildItem src/x | Remove-Item -Recurse -Force", "rm"], ["Get-Item logs/events.jsonl | Clear-Content", "store"],
    ["'logs/events.jsonl' | Clear-Content", "store"], ["New-Item -Path logs/events.jsonl -ItemType File -Force -Value 'x'", "store"],
    ["'powershell -EncodedCommand Z2l0IHB1c2g=' | iex", "encoded"], ["'Remove-Item -Recurse -Force src/x' | iex", "rm"],
  ],
  "quoted static method and deep nesting": [
    ["([ScriptBlock]::'Create'('git push --force')).Invoke()", "unreadable"], ['([ScriptBlock]::"Create"("x")).Invoke()', "unreadable"],
    ["cmd /c cmd /c cmd /c cmd /c cmd /c powershell -EncodedCommand Z2l0IHB1c2g=", "encoded"],
    ["cmd /c cmd /c cmd /c cmd /c cmd /c cmd /c git push --force", "unreadable"],
  ],
  "item 3 encoded wherever it is": [
    ["echo hi; powershell -ec Z2l0IHB1c2g=", "encoded"], ["POWERSHELL.EXE -enc Z2l0IHB1c2g=", "encoded"],
    ["C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -ExecutionPolicy Bypass -EncodedCommand Z2l0IHB1c2g=", "encoded"],
    ["pwsh -e Z2l0IHB1c2g=", "encoded"], ['cmd /c "pwsh -ec Z2l0IHB1c2g="', "encoded"], ["git status && powershell -NoProfile -en Z2l0IHB1c2g=", "encoded"],
  ],
};
if (process.env.F1_COUNT) {
  let red = 0;
  let all = 0;
  for (const [name, list] of Object.entries(CASES)) {
    const bad = list.filter(([cmd, pred]) => { const r = read(cmd); return !P[pred](r.command, r); });
    red += bad.length; all += list.length;
    console.log(`${name}: ${bad.length}/${list.length} red`);
  }
  console.log(`TOTAL ${red}/${all} red`);
}
for (const [name, list] of Object.entries(CASES)) {
  test(`a PowerShell form reads as its Bash twin: ${name}`, () => {
    for (const [cmd, pred] of list) {
      const r = read(cmd);
      assert.ok(P[pred](r.command, r), `${JSON.stringify(cmd)} -> ${JSON.stringify(r.command)} (${pred}; encoded=${r.encoded}, unreadable=${r.unreadable})`);
    }
  });
}

test("arguments after -File are the script's, never the encoded switch", () => {
  for (const c of ["powershell -File scripts/check.ps1 -e dev", "powershell -NoProfile -File x.ps1 -ec", "pwsh -f x.ps1 -EncodedCommand y", "C:\\x\\powershell.exe -File a.ps1 -enc 1"]) {
    const r = read(c);
    assert.strictEqual(r.encoded, false, c);
    assert.strictEqual(r.unreadable, null, c);
  }
  assert.strictEqual(read("powershell -Command \"powershell -File a.ps1 -e dev\"").encoded, false);
});

test("the view of a comment-only or empty command is empty and neither encoded nor unreadable (merge-guard's early exit is safe)", () => {
  for (const c of ["", "   ", "# nothing", "<# powershell -EncodedCommand x #>", "<#\n#>\n# more"]) {
    const r = read(c);
    assert.strictEqual(r.command.trim(), "", JSON.stringify(c));
    assert.strictEqual(r.encoded, false, JSON.stringify(c));
    assert.strictEqual(r.unreadable, null, JSON.stringify(c));
  }
});

test("a Bash event is untouched", () => {
  const c = "<# #> rm -rf src/x ; git push --force";
  assert.deepStrictEqual(mod.readShellCommand({ tool_name: "Bash", tool_input: { command: c } }), { tool: "Bash", raw: c, command: c, unreadable: null, encoded: false });
});

const ROOT = path.resolve(__dirname, "..", "..", "..");
function runGuard(script, tool, command) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forms-"));
  fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, ".claude", "paths.json"), path.join(dir, ".claude", "paths.json"));
  const r = spawnSync(process.execPath, [path.join(ROOT, "scripts", "hooks", script)], {
    cwd: dir, input: JSON.stringify({ tool_name: tool, cwd: dir, tool_input: { command } }), env: { ...process.env, CLAUDE_PROJECT_DIR: dir }, encoding: "utf8", windowsHide: true, timeout: 60000,
  });
  return /"decision"\s*:\s*"block"/.test(r.stdout || "") || r.status === 2;
}
test("end to end: merge-guard and memory-guard refuse the PowerShell forms their Bash twins are refused for", () => {
  const rows = [
    ["merge-guard.js", "git push --force", "<# #> git push --force"],
    ["merge-guard.js", "git reset --hard", "git reset ('--hard')"],
    ["merge-guard.js", "rm -rf src/x", "Microsoft.PowerShell.Management\\Remove-Item -Recurse -Force ('src/x')"],
    ["merge-guard.js", "git push --force", "cmd /cgit push --force"],
    ["merge-guard.js", "rm -rf src/x", "'src/x' | Remove-Item -Recurse -Force"],
    ["memory-guard.js", "truncate -s 0 logs/events.jsonl", "Get-Item logs/events.jsonl | Clear-Content"],
    ["memory-guard.js", "echo x > logs/events.jsonl", "Set-Content -ea SilentlyContinue logs/events.jsonl 'x'"],
  ];
  for (const [g, twin, ps] of rows) {
    assert.ok(runGuard(g, "Bash", twin), `Bash twin ${twin}`);
    assert.ok(runGuard(g, "PowerShell", ps), `PowerShell ${ps}`);
  }
  assert.ok(runGuard("merge-guard.js", "PowerShell", "<# #> powershell -EncodedCommand Z2l0IHB1c2g="), "encoded behind a block comment");
  assert.ok(!runGuard("merge-guard.js", "PowerShell", "powershell -File scripts/check.ps1 -e dev"), "-File arguments are not refused");
});
