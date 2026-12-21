# reproduce-the-demo.ps1
# Short demo run for the 3-minute demo video.
# Runs the Detector on target-app, then shows the ranked flaky test list.
#
# Usage: .\scripts\reproduce-the-demo.ps1

$ErrorActionPreference = "Stop"
$repoRoot = Resolve-Path "."
$testtrustDir = Join-Path $repoRoot "testtrust"

Write-Host "=== TestTrust Demo Reproduction (3-minute) ===" -ForegroundColor Cyan
Write-Host "Repo root: $repoRoot"

# Ensure Omega CLI
$omega = Get-Command "omega" -ErrorAction SilentlyContinue
if (-not $omega) {
    Write-Host "Installing Omega CLI..."
    npm install -g @future-agi/omega
}

Push-Location $testtrustDir
npm install
Pop-Location

Write-Host "Running Detector (5 repeats)..." -ForegroundColor Green
npx tsx agents/detector.ts 5

Write-Host "`n=== Demo complete ===" -ForegroundColor Cyan
Write-Host "Check runs/queue.json for the ranked flaky test list."
Write-Host "Check runs/logs/detector.log for step-by-step output."
