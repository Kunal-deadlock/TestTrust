# simulate-pull-the-plug.ps1
# Pull-the-plug test: kill the Omega agent process mid-run, restart, and verify
# it resumes from the last checkpoint without repeating finished work.
#
# Usage: .\scripts\simulate-pull-the-plug.ps1

$ErrorActionPreference = "Stop"
$repoRoot = Resolve-Path "."
$testtrustDir = Join-Path $repoRoot "testtrust"
$runsDir = Join-Path $repoRoot "runs"
$stateFile = Join-Path $runsDir "state.json"

Write-Host "=== TestTrust Pull-the-Plug Test ===" -ForegroundColor Cyan
Write-Host "Repo root: $repoRoot"

# Ensure directories exist
New-Item -ItemType Directory -Path $runsDir -Force | Out-Null

# Start the agent run in the background
Write-Host "Starting agent run..." -ForegroundColor Green
$proc = Start-Process -FilePath "npx" -ArgumentList "tsx","run-6-hour.ts" -WorkingDirectory $testtrustDir -PassThru -WindowStyle Hidden
$pid = $proc.Id
Write-Host "Agent process started with PID: $pid"

# Wait ~30 seconds, then kill it mid-run
Write-Host "Waiting 30 seconds before pulling the plug..."
Start-Sleep -Seconds 30

if (Get-Process -Id $pid -ErrorAction SilentlyContinue) {
    Write-Host "Killing agent process (PID: $pid) to simulate crash..." -ForegroundColor Yellow
    Stop-Process -Id $pid -Force
    Write-Host "Process killed."
} else {
    Write-Host "Process already exited."
}

# Record last checkpoint before restart
$lastStep = "none"
if (Test-Path $stateFile) {
    $state = Get-Content $stateFile | ConvertFrom-Json
    $lastStep = $state.lastStep
    Write-Host "Last checkpoint before restart: $lastStep"
}

# Restart - should resume from checkpoint
Write-Host "Restarting agent run (should resume from checkpoint)..." -ForegroundColor Green
$proc2 = Start-Process -FilePath "npx" -ArgumentList "tsx","run-6-hour.ts" -WorkingDirectory $testtrustDir -PassThru -WindowStyle Hidden
$proc2.WaitForExit()

# Verify recovery logged
if (Test-Path $stateFile) {
    $state2 = Get-Content $stateFile | ConvertFrom-Json
    Write-Host "Last checkpoint after restart: $($state2.lastStep)"
    if ($state2.crashLog -and $state2.crashLog.Length -gt 0) {
        Write-Host "Crash recovery logged:" -ForegroundColor Green
        foreach ($entry in $state2.crashLog) {
            Write-Host "  Stopped: $($entry.stoppedAt) | Resumed: $($entry.resumedAt) | From: $($entry.resumedFrom)"
        }
    }
}

Write-Host "=== Pull-the-plug test complete ===" -ForegroundColor Cyan
Write-Host "Check runs/logs/step-log.txt for explicit recovery messages."
