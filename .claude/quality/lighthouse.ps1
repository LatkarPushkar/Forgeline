# =====================================================================
# Factory quality client - Lighthouse audits (performance, accessibility,
# SEO, best-practices) against a LIVE deployment, gated on score budgets.
# =====================================================================
# Usage:
#   lighthouse.ps1 test                          Verify node/npx + a Chromium binary
#   lighthouse.ps1 audit <baseUrl> <outDir> [paths]
#       Audit one or more pages (comma-separated paths, default "/").
#       Writes <outDir>/lighthouse-<slug>.report.{json,html} per page and
#       prints per-category scores. Exit 0 = all budgets met, 1 = below
#       budget, 0 with SKIPPED = tooling unavailable (never a silent pass).
#
# Budgets (0-100, override via env vars before calling):
#   LH_MIN_PERFORMANCE    default 50   (local tunnels are slow - trend floor)
#   LH_MIN_ACCESSIBILITY  default 90
#   LH_MIN_SEO            default 90
#   LH_MIN_BEST_PRACTICES default 80
#
# Chrome discovery order: CHROME_PATH env -> Playwright chromium cache ->
# Microsoft Edge (chromium-based, present on every Windows 11).
# Rules: ASCII only. A missing toolchain is reported as SKIPPED and exits 0
# so the orchestrator can record it - the same policy as missing security
# scanners: skipped is never treated as passed.
# =====================================================================

param(
    [Parameter(Mandatory = $true, Position = 0)][string]$Command,
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$Args
)

$ErrorActionPreference = "Stop"

$MinPerf = if ($env:LH_MIN_PERFORMANCE)    { [int]$env:LH_MIN_PERFORMANCE }    else { 50 }
$MinA11y = if ($env:LH_MIN_ACCESSIBILITY)  { [int]$env:LH_MIN_ACCESSIBILITY }  else { 90 }
$MinSeo  = if ($env:LH_MIN_SEO)            { [int]$env:LH_MIN_SEO }            else { 90 }
$MinBp   = if ($env:LH_MIN_BEST_PRACTICES) { [int]$env:LH_MIN_BEST_PRACTICES } else { 80 }

function Find-Chrome {
    if ($env:CHROME_PATH -and (Test-Path $env:CHROME_PATH)) { return $env:CHROME_PATH }
    # Playwright's chromium (full build, not the headless shell)
    $pwCache = Join-Path $env:LOCALAPPDATA "ms-playwright"
    if (Test-Path $pwCache) {
        $candidates = Get-ChildItem $pwCache -Directory |
            Where-Object { $_.Name -match '^chromium-\d+$' } |
            Sort-Object Name -Descending
        foreach ($c in $candidates) {
            foreach ($sub in @("chrome-win\chrome.exe", "chrome-win64\chrome.exe")) {
                $p = Join-Path $c.FullName $sub
                if (Test-Path $p) { return $p }
            }
        }
    }
    # Edge is chromium-based and ships with Windows
    foreach ($p in @(
        "$env:ProgramFiles (x86)\Microsoft\Edge\Application\msedge.exe",
        "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
    )) {
        if (Test-Path $p) { return $p }
    }
    return $null
}

function Find-Npx {
    $cmd = Get-Command npx.cmd -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $cmd = Get-Command npx -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}

switch ($Command.ToLower()) {

    "test" {
        $npx = Find-Npx
        $chrome = Find-Chrome
        if ($npx)    { Write-Host "OK - npx found ($npx)" }        else { Write-Host "MISSING - npx (install Node.js)" }
        if ($chrome) { Write-Host "OK - chromium found ($chrome)" } else { Write-Host "MISSING - no Chrome/Edge/Playwright chromium" }
        if ($npx -and $chrome) {
            Write-Host "OK - Lighthouse ready (budgets: perf>=$MinPerf a11y>=$MinA11y seo>=$MinSeo bp>=$MinBp)"
        } else {
            Write-Host "NOT READY - audits will be reported as SKIPPED"
            exit 1
        }
    }

    "audit" {
        $baseUrl = $Args[0]
        $outDir  = $Args[1]
        $paths   = if ($Args[2]) { $Args[2] -split "," } else { @("/") }
        if (-not $baseUrl -or -not $outDir) {
            Write-Error "Usage: lighthouse.ps1 audit <baseUrl> <outDir> [comma,separated,paths]"; exit 1
        }

        $npx = Find-Npx
        $chrome = Find-Chrome
        if (-not $npx -or -not $chrome) {
            Write-Host "SKIPPED - Lighthouse toolchain unavailable (npx: $([bool]$npx), chromium: $([bool]$chrome)). NOT a pass."
            exit 0
        }
        if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Force $outDir | Out-Null }

        $env:CHROME_PATH = $chrome
        $failures = @()
        $summary  = @()

        foreach ($path in $paths) {
            $path = $path.Trim()
            $url = $baseUrl.TrimEnd("/") + $path
            $slug = ($path.Trim("/") -replace "[^A-Za-z0-9]+", "-")
            if (-not $slug) { $slug = "home" }
            $outBase = Join-Path $outDir "lighthouse-$slug"

            Write-Host "Auditing $url ..."
            # Run via cmd /c with stderr to a log file - NEVER 2>$null a native
            # exe under EAP=Stop (PS 5.1 turns stderr into a terminating error).
            $lhLog = Join-Path $outDir "lighthouse-$slug.log"
            # NOTE: with multiple --output formats lighthouse appends
            # ".report.<ext>" to the basename itself - pass the bare basename.
            $lhArgs = "--yes lighthouse@12 `"$url`" --quiet --output json --output html --output-path `"$outBase`" --only-categories=performance,accessibility,seo,best-practices --chrome-flags=`"--headless=new --no-sandbox --disable-gpu`" --max-wait-for-load 45000"
            cmd /c "`"$npx`" $lhArgs 2>`"$lhLog`""
            if ($LASTEXITCODE -ne 0 -or -not (Test-Path "$outBase.report.json")) {
                Write-Host "  ERROR - lighthouse run failed for $url (exit $LASTEXITCODE)"
                $failures += "$path (run failed)"
                continue
            }

            $r = Get-Content "$outBase.report.json" -Raw | ConvertFrom-Json
            $perf = [int][Math]::Round(100 * $r.categories.performance.score)
            $a11y = [int][Math]::Round(100 * $r.categories.accessibility.score)
            $seo  = [int][Math]::Round(100 * $r.categories.seo.score)
            $bp   = [int][Math]::Round(100 * $r.categories.'best-practices'.score)

            $line = "$path : perf=$perf a11y=$a11y seo=$seo best-practices=$bp"
            $pageFail = @()
            if ($perf -lt $MinPerf) { $pageFail += "perf $perf<$MinPerf" }
            if ($a11y -lt $MinA11y) { $pageFail += "a11y $a11y<$MinA11y" }
            if ($seo  -lt $MinSeo)  { $pageFail += "seo $seo<$MinSeo" }
            if ($bp   -lt $MinBp)   { $pageFail += "best-practices $bp<$MinBp" }
            if ($pageFail.Count -gt 0) {
                $failures += "$path ($($pageFail -join ', '))"
                Write-Host "  BELOW BUDGET - $line"
            } else {
                Write-Host "  OK - $line"
            }
            $summary += $line
        }

        # Machine-readable summary for the orchestrator/report
        $summaryPath = Join-Path $outDir "lighthouse-summary.txt"
        $header = "budgets: perf>=$MinPerf a11y>=$MinA11y seo>=$MinSeo bp>=$MinBp"
        Set-Content -Path $summaryPath -Value (@($header) + $summary + @("verdict: " + $(if ($failures.Count -eq 0) { "PASS" } else { "FAIL: " + ($failures -join "; ") }))) -Encoding ASCII

        if ($failures.Count -gt 0) {
            Write-Host "VERDICT: FAIL - $($failures.Count) page(s) below budget: $($failures -join '; ')"
            exit 1
        }
        Write-Host "VERDICT: PASS - all $($paths.Count) page(s) meet budgets (reports in $outDir)"
    }

    default {
        Write-Error "Unknown command '$Command'. Commands: test, audit. See .claude/quality/README.md."
        exit 1
    }
}
