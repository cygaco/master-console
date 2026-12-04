param(
    [string]$Target = (Get-Location).Path,
    [switch]$DryRun,
    [switch]$SkipPrompt,
    [switch]$Update
)

$Source = Split-Path -Parent $MyInvocation.MyCommand.Path

if ($Target -notmatch '^[A-Za-z]:[\\/]?$') {
    $trimmed = $Target.TrimEnd('\', '/')
    if ($trimmed.Length -gt 0) { $Target = $trimmed }
}

if ($Update) {
    if (-not (Test-Path -LiteralPath (Join-Path $Target ".claude\framework-installed.json"))) {
        Write-Host "-Update needs an existing MC install at $Target. Run install.ps1 without -Update first."
        exit 1
    }
    Write-Host "/mc:update is the way to update an install; install.ps1 -Update copies no files."
    Write-Host "Open the project in Claude Code and run:  /mc:update   (a preview), then  /mc:update --apply"
    exit 0
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host "Node.js is needed to install MC. Install Node.js 20 or newer from https://nodejs.org, then run this again."
    exit 1
}
if (-not (Test-Path -LiteralPath (Join-Path $Source "scripts\mc-setup.js"))) {
    Write-Host "Run install.ps1 from the Master Console folder (the one holding scripts\mc-setup.js)."
    exit 1
}

$flags = @()
if ($DryRun)     { $flags += "--dry-run" }
if ($SkipPrompt) { $flags += "--yes" }
$global:LASTEXITCODE = $null
& node (Join-Path $Source "scripts\mc-setup.js") @flags -- $Target
if ($null -eq $LASTEXITCODE) { exit 1 }
exit $LASTEXITCODE
