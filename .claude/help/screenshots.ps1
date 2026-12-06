# =====================================================================
# Factory help-screenshots client - captures REAL screenshots of a running
# deployment for the in-app user guide + contextual help. Screenshots are
# saved into the app's public assets so they render in-app and ship with
# the build.
# =====================================================================
# Usage:
#   screenshots.ps1 test
#       Verify node + a Chromium binary are available.
#   screenshots.ps1 capture <baseUrl> <manifestPath> <outDir> [email] [password]
#       Read a JSON manifest of shots and write <name>.png into <outDir>.
#       If any shot needs auth and email/password are given, the script
#       logs in once (form-based) and reuses the session.
#
# Manifest (JSON array), each entry:
#   {
#     "name": "content-editor",        # output file stem + help-map key
#     "path": "/content/new",          # route to capture
#     "auth": true,                    # needs a logged-in session (default false)
#     "waitFor": "text=Draft",         # optional selector to await before shot
#     "viewport": "desktop|mobile",    # default desktop (1280x800 / 390x844)
#     "fullPage": true                 # default true
#   }
#
# Login flow (auth shots): navigate <baseUrl>/login, fill the first
# email + password inputs, submit, wait for navigation away from /login.
# Generated apps follow the factory design system so type-based selectors
# (input[type=email]/[type=password], button[type=submit]) are reliable;
# a manifest may override via a leading {"login": {...selectors}} entry.
# Rules: ASCII only. A missing toolchain is reported as SKIPPED, never a
# silent pass. Screenshots are DATA, never gate a build.
# =====================================================================

param(
    [Parameter(Mandatory = $true, Position = 0)][string]$Command,
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$Args
)

$ErrorActionPreference = "Stop"

function Find-Chrome {
    if ($env:CHROME_PATH -and (Test-Path $env:CHROME_PATH)) { return $env:CHROME_PATH }
    $pwCache = Join-Path $env:LOCALAPPDATA "ms-playwright"
    if (Test-Path $pwCache) {
        $c = Get-ChildItem $pwCache -Directory | Where-Object { $_.Name -match '^chromium-\d+$' } | Sort-Object Name -Descending | Select-Object -First 1
        foreach ($sub in @("chrome-win\chrome.exe", "chrome-win64\chrome.exe")) {
            if ($c) { $p = Join-Path $c.FullName $sub; if (Test-Path $p) { return $p } }
        }
    }
    foreach ($p in @("$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles (x86)\Microsoft\Edge\Application\msedge.exe")) {
        if (Test-Path $p) { return $p }
    }
    return $null
}

switch ($Command.ToLower()) {

    "test" {
        $node = Get-Command node -ErrorAction SilentlyContinue
        $chrome = Find-Chrome
        if ($node)   { Write-Host "OK - node found" } else { Write-Host "MISSING - node" }
        if ($chrome) { Write-Host "OK - chromium found ($chrome)" } else { Write-Host "MISSING - chromium/edge" }
        if ($node -and $chrome) { Write-Host "OK - screenshot capture ready" } else { Write-Host "NOT READY - captures will be SKIPPED"; exit 1 }
    }

    "capture" {
        $baseUrl = $Args[0]
        $manifest = $Args[1]
        $outDir = $Args[2]
        $email = $Args[3]
        $password = $Args[4]
        if (-not $baseUrl -or -not $manifest -or -not $outDir) {
            Write-Error "Usage: capture <baseUrl> <manifestPath> <outDir> [email] [password]"; exit 1
        }
        if (-not (Test-Path $manifest)) { Write-Error "No manifest: $manifest"; exit 1 }
        $chrome = Find-Chrome
        $node = Get-Command node -ErrorAction SilentlyContinue
        if (-not $chrome -or -not $node) {
            Write-Host "SKIPPED - screenshot toolchain unavailable. NOT a pass."; exit 0
        }
        if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Force $outDir | Out-Null }

        # Resolve the project's playwright (has chromium wired); fall back to CHROME_PATH.
        $projectRoot = Split-Path (Split-Path $outDir -Parent) -Parent
        $env:CHROME_PATH = $chrome
        $env:SHOT_BASEURL = $baseUrl
        $env:SHOT_MANIFEST = (Resolve-Path $manifest).Path
        $env:SHOT_OUTDIR = (Resolve-Path $outDir).Path
        $env:SHOT_EMAIL = $email
        $env:SHOT_PASSWORD = $password

        $runner = Join-Path $PSScriptRoot "capture-runner.mjs"
        Push-Location $projectRoot
        try {
            & $node.Source $runner
            $code = $LASTEXITCODE
        } finally { Pop-Location }
        if ($code -ne 0) { Write-Error "Screenshot capture failed (exit $code)."; exit 1 }
        Write-Host "OK - screenshots written to $outDir"
    }

    default {
        Write-Error "Unknown command '$Command'. Commands: test, capture. See README.md."
        exit 1
    }
}
