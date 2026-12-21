# start-the-6-hour-run.ps1
# Starts the TestTrust 6-hour unattended flaky-test hunt.
# Runs the Omega agent team (Detector -> Investigator -> Fixer -> Verifier -> Reporter)
# continuously for 6 hours with timestamped step logs in runs/.
#
# Usage: .\scripts\start-the-6-hour-run.ps1

$ErrorActionPreference = "Stop"
$repoRoot = Resolve-Path "."
$testtrustDir = Join-Path $repoRoot "testtrust"

Write-Host "=== TestTrust 6-hour unattended run ===" -ForegroundColor Cyan
Write-Host "Repo root: $repoRoot"
Write-Host "Start: $(Get-Date -Format o)"

# Ensure Omega CLI is available
$omega = Get-Command "omega" -ErrorAction SilentlyContinue
if (-not $omega) {
    Write-Host "Omega CLI not found. Installing @future-agi/omega..." -ForegroundColor Yellow
    npm install -g @future-agi/omega
}

# Ensure dependencies installed
Push-Location $testtrustDir
Write-Host "Installing testtrust dependencies..."
npm install
Pop-Location

# Run the 6-hour unattended loop
Write-Host "Starting 6-hour run..." -ForegroundColor Green
npx tsx run-6-hour.ts

Write-Host "=== 6-hour run complete ===" -ForegroundColor Cyan
Write-Host "End: $(Get-Date -Format o)"
Write-Host "Check runs/ for logs and state."
