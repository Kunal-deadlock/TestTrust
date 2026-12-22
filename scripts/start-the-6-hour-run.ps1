# start-the-6-hour-run.ps1
# Starts the TestTrust 6-hour unattended night shift.
# The role agents run as steps of an Omega workflow executed by Omega's
# AgentWorkflowRunner; checkpoints, progress and heartbeats persist in runs/.
#
# Usage: .\scripts\start-the-6-hour-run.ps1

$ErrorActionPreference = "Stop"
$repoRoot = Resolve-Path "."
$testtrustDir = Join-Path $repoRoot "testtrust"

Write-Host "=== TestTrust 6-hour unattended run ===" -ForegroundColor Cyan
Write-Host "Repo root: $repoRoot"
Write-Host "Start: $(Get-Date -Format o)"

Push-Location $testtrustDir
try {
    Write-Host "Installing testtrust dependencies..."
    npm install --ignore-scripts

    Write-Host "Starting 6-hour Omega night shift..." -ForegroundColor Green
    npx tsx run-6-hour.ts
} finally {
    Pop-Location
}

Write-Host "=== 6-hour run complete ===" -ForegroundColor Cyan
Write-Host "End: $(Get-Date -Format o)"
Write-Host "Check runs/logs/night-shift.jsonl, runs/logs/step-log.txt and runs/omega-run.json."
