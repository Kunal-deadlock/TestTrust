# simulate-pull-the-plug.ps1
# Pull-the-plug test: kill the Omega night-shift worker mid-cycle, restart it and
# verify from the persisted checkpoint and logs that it resumes without repeating
# completed work. Runs a short demo window, separate from the 6-hour run.
#
# Usage: .\scripts\simulate-pull-the-plug.ps1

param(
    [string]$Hours = "0.012"
)

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$env:PULL_PLUG_HOURS = $Hours

Write-Host "=== TestTrust Pull-the-Plug Test ===" -ForegroundColor Cyan
& node (Join-Path $scriptDir "pull-the-plug-test.mjs")
exit $LASTEXITCODE
