"use strict";
const cp = require("child_process");
const path = require("path");
const { isInside, makeRewriter } = require("./paths");

const PS_SCRIPT = `
$ErrorActionPreference = 'Stop'
if (-not [Environment]::Is64BitProcess) { throw 'not 64-bit' }
$an = New-Object System.Reflection.AssemblyName('MvMem')
$ab = [AppDomain]::CurrentDomain.DefineDynamicAssembly($an, [System.Reflection.Emit.AssemblyBuilderAccess]::Run)
$mb = $ab.DefineDynamicModule('MvMem')
$tb = $mb.DefineType('MvNative', [System.Reflection.TypeAttributes]'Public,Class,Sealed,Abstract')
function Def([string]$dll, [string]$name, [Type]$ret, [Type[]]$params) {
  $m = $tb.DefinePInvokeMethod($name, $dll, [System.Reflection.MethodAttributes]'Public,Static,PinvokeImpl', [System.Reflection.CallingConventions]::Standard, $ret, $params, [System.Runtime.InteropServices.CallingConvention]::Winapi, [System.Runtime.InteropServices.CharSet]::Unicode)
  $m.SetImplementationFlags([System.Reflection.MethodImplAttributes]::PreserveSig)
}
Def 'kernel32.dll' 'OpenProcess' ([IntPtr]) @([uint32], [int], [uint32])
Def 'kernel32.dll' 'CloseHandle' ([int]) @([IntPtr])
Def 'kernel32.dll' 'ReadProcessMemory' ([int]) @([IntPtr], [IntPtr], [IntPtr], [IntPtr], [IntPtr])
Def 'kernel32.dll' 'IsWow64Process' ([int]) @([IntPtr], [IntPtr])
Def 'ntdll.dll' 'NtQueryInformationProcess' ([int]) @([IntPtr], [int], [IntPtr], [int], [IntPtr])
$T = $tb.CreateType()
$M = [Runtime.InteropServices.Marshal]
$buf = $M::AllocHGlobal(64)
function Cwd([int]$procId) {
  $h = $T::OpenProcess(0x0410, 0, [uint32]$procId)
  if ($h -eq [IntPtr]::Zero) { return '?denied' }
  try {
    [void]$T::IsWow64Process($h, $buf)
    if ($M::ReadInt32($buf, 0) -ne 0) { return '?wow64' }
    if ($T::NtQueryInformationProcess($h, 0, $buf, 48, [IntPtr]::Zero) -ne 0) { return '?query' }
    $peb = $M::ReadInt64($buf, 8)
    if ($T::ReadProcessMemory($h, [IntPtr]($peb + 0x20), $buf, [IntPtr]8, [IntPtr]::Zero) -eq 0) { return '?peb' }
    $pp = $M::ReadInt64($buf, 0)
    if ($T::ReadProcessMemory($h, [IntPtr]($pp + 0x38), $buf, [IntPtr]16, [IntPtr]::Zero) -eq 0) { return '?params' }
    $len = $M::ReadInt16($buf, 0) -band 0xFFFF
    $sp = $M::ReadInt64($buf, 8)
    if ($len -eq 0 -or $sp -eq 0) { return '' }
    $sb = $M::AllocHGlobal($len + 2)
    try {
      if ($T::ReadProcessMemory($h, [IntPtr]$sp, $sb, [IntPtr]$len, [IntPtr]::Zero) -eq 0) { return '?str' }
      return $M::PtrToStringUni($sb, [int]($len / 2))
    } finally { $M::FreeHGlobal($sb) }
  } finally { [void]$T::CloseHandle($h) }
}
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$out = @()
foreach ($p in (Get-CimInstance Win32_Process)) {
  $c = Cwd ([int]$p.ProcessId)
  $out += [pscustomobject]@{ pid = [int]$p.ProcessId; ppid = [int]$p.ParentProcessId; name = [string]$p.Name; cmd = [string]$p.CommandLine; cwd = [string]$c }
}
ConvertTo-Json -InputObject @($out) -Compress -Depth 3
`;

function powershellLaunch(env = process.env) {
  const root = env.SystemRoot || env.SYSTEMROOT || env.windir || "C:\\Windows";
  const dir = path.win32.join(root, "System32");
  return { exe: path.win32.join(dir, "WindowsPowerShell", "v1.0", "powershell.exe"), cwd: dir };
}

function listProcesses() {
  if (process.platform !== "win32") return { ok: false, error: "this is not Windows" };
  const b64 = Buffer.from(PS_SCRIPT, "utf16le").toString("base64");
  const launch = powershellLaunch();
  const r = cp.spawnSync(
    launch.exe,
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", b64],
    { encoding: "utf8", maxBuffer: 1 << 28, timeout: 180000, windowsHide: true, cwd: launch.cwd }
  );
  if (r.status !== 0) {
    const msg = (r.stderr || (r.error && r.error.message) || "helper failed").toString().trim().split(/\r?\n/)[0];
    return { ok: false, error: msg };
  }
  try {
    const arr = JSON.parse(r.stdout.replace(/^﻿/, ""));
    return { ok: true, procs: Array.isArray(arr) ? arr : [arr] };
  } catch (e) {
    return { ok: false, error: "helper output unreadable" };
  }
}

function processesUsing(folder, { list = listProcesses } = {}) {
  const r = list();
  if (!r.ok) return { error: `The check for programs still using this folder could not run (${r.error}).` };
  const byPid = new Map(r.procs.map((p) => [p.pid, p]));
  const anc = new Set();
  let q = process.pid;
  for (let i = 0; i < 64 && q && byPid.has(q) && !anc.has(q); i++) {
    anc.add(q);
    q = byPid.get(q).ppid;
  }
  const desc = new Set();
  for (const p of r.procs) {
    let x = p.pid;
    for (let i = 0; i < 64 && byPid.has(x); i++) {
      if (x === process.pid) { desc.add(p.pid); break; }
      x = byPid.get(x).ppid;
    }
  }
  const rw = makeRewriter(folder, folder + "-x", { detect: true });
  const names = new Set();
  for (const p of r.procs) {
    if (p.pid === process.pid || desc.has(p.pid)) continue;
    const cwd = p.cwd || "";
    if (cwd && !cwd.startsWith("?") && isInside(cwd, folder)) { names.add(p.name); continue; }
    if (!anc.has(p.pid) && p.cmd && rw(p.cmd).count > 0) names.add(p.name);
  }
  return { names: [...names].sort() };
}

module.exports = { processesUsing, listProcesses, powershellLaunch };
