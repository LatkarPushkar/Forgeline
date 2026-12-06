# ==============================================================================
# Factory Security Client - thin PowerShell wrapper over the open-source
# security stack: Gitleaks (secrets), Semgrep (SAST), Trivy (dependency CVEs +
# open-source license compliance), OWASP ZAP (DAST against the running app).
#
# Every factory security operation goes through this one script so the
# orchestrator and agents never hand-roll scanner invocations. Tools that are
# not installed are reported as SKIPPED - the pipeline degrades gracefully.
#
# Usage:
#   ./scan.ps1 <command> [args...]
#
# Commands:
#   test                       Report which scanners are installed / missing
#   secrets <path>             Gitleaks: scan working tree + git history for secrets
#   sast <path>                Semgrep: static analysis of first-party code
#   deps <path>                Trivy: dependency vulnerabilities + license compliance
#   dast <url> <path>          OWASP ZAP: spider + passive scan of a RUNNING app;
#                              results written under <path>/.factory/security/
#   install-hook <path>        Install a gitleaks pre-commit hook into <path>/.git
#   all <path> [url]           Run every available scanner (dast only if url given),
#                              write consolidated security-report.md, print VERDICT
#
# Results: JSON per tool + security-report.md in <path>/.factory/security/
# Gate: exit 1 from 'all' when findings at/above $env:SECURITY_FAIL_ON severities
#       (default "CRITICAL,HIGH") are present. Individual commands always exit 0
#       unless the tool itself errors, and print "<TOOL>: <counts>" on the last line.
# ==============================================================================

param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Command,

    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$Rest
)

$ErrorActionPreference = "Stop"

$FailOn = @("CRITICAL", "HIGH")
if ($env:SECURITY_FAIL_ON) { $FailOn = $env:SECURITY_FAIL_ON.ToUpper() -split "," | ForEach-Object { $_.Trim() } }

# --- Tool discovery -----------------------------------------------------------
# PATH first, then winget's install locations and Python Scripts dirs - freshly
# installed tools are found even in shells whose PATH predates the install.
function Find-Exe([string]$name) {
    $cmd = Get-Command $name -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $link = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links\$name.exe"
    if (Test-Path $link) { return $link }
    $pkg = Get-ChildItem (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Packages") `
        -Recurse -Filter "$name.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($pkg) { return $pkg.FullName }
    $scripts = Get-ChildItem (Join-Path $env:LOCALAPPDATA "Programs\Python") `
        -Recurse -Filter "$name.exe" -ErrorAction SilentlyContinue | Where-Object { $_.Directory.Name -eq "Scripts" } | Select-Object -First 1
    if ($scripts) { return $scripts.FullName }
    return $null
}

# ZAP is launched as "java -jar zap-*.jar" from its install dir (zap.bat only
# works when the shell is already cd'd there, and it uses whatever old 'java'
# is on PATH). Returns the path to the ZAP jar, or $null.
function Find-Zap {
    $dirs = @(
        (Join-Path $env:ProgramFiles "ZAP\Zed Attack Proxy"),
        (Join-Path ${env:ProgramFiles(x86)} "ZAP\Zed Attack Proxy"),
        (Join-Path $env:LOCALAPPDATA "Programs\ZAP\Zed Attack Proxy")
    )
    foreach ($d in $dirs) {
        if ($d -and (Test-Path $d)) {
            $jar = Get-ChildItem (Join-Path $d "zap-*.jar") -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($jar) { return $jar.FullName }
        }
    }
    return $null
}

# ZAP needs Java 17+. Prefer a modern JRE/JDK install over whatever 'java' is
# on PATH (often a stale Java 8 from the Oracle javapath shim).
function Find-Java {
    $globs = @(
        (Join-Path $env:ProgramFiles "Eclipse Adoptium\j*\bin\java.exe"),
        (Join-Path $env:ProgramFiles "Microsoft\jdk-*\bin\java.exe"),
        (Join-Path $env:ProgramFiles "Java\jdk-1[7-9]*\bin\java.exe"),
        (Join-Path $env:ProgramFiles "Java\jdk-2*\bin\java.exe")
    )
    foreach ($g in $globs) {
        $hit = Get-ChildItem $g -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
        if ($hit) { return $hit.FullName }
    }
    $cmd = Get-Command "java" -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}

$Gitleaks = Find-Exe "gitleaks"
$Semgrep  = Find-Exe "semgrep"
$Trivy    = Find-Exe "trivy"
$Zap      = Find-Zap
$Java     = Find-Java

# --- Helpers -------------------------------------------------------------------
function Get-ResultsDir([string]$projectPath) {
    $dir = Join-Path (Resolve-Path $projectPath) ".factory\security"
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force $dir | Out-Null }
    return $dir
}

# Run a native scanner without letting its stderr logging become a terminating
# NativeCommandError (PowerShell 5.1 + $ErrorActionPreference=Stop). Returns the
# exit code; stdout/stderr are discarded - scanners write their reports to files.
function Invoke-Tool([string]$exe, [string[]]$toolArgs) {
    $eap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try     { & $exe @toolArgs 2>&1 | Out-Null; return $LASTEXITCODE }
    finally { $ErrorActionPreference = $eap }
}

function Read-Json([string]$file) {
    if (-not (Test-Path $file)) { return $null }
    $raw = Get-Content $file -Raw
    if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
    return $raw | ConvertFrom-Json
}

# Each scanner returns a summary object:
#   @{ tool; ran; counts = @{CRITICAL;HIGH;MEDIUM;LOW;INFO}; findings = @(@{severity;rule;location;detail}) }
function New-Summary([string]$tool) {
    return @{
        tool = $tool; ran = $false
        counts = @{ CRITICAL = 0; HIGH = 0; MEDIUM = 0; LOW = 0; INFO = 0 }
        findings = @()
    }
}

function Write-SummaryLine($s) {
    if (-not $s.ran) { Write-Host "$($s.tool.ToUpper()): SKIPPED (not installed)"; return }
    $c = $s.counts
    Write-Host "$($s.tool.ToUpper()): $($c.CRITICAL) critical, $($c.HIGH) high, $($c.MEDIUM) medium, $($c.LOW) low"
}

# --- Gitleaks (secrets) ---------------------------------------------------------
function Invoke-Secrets([string]$projectPath) {
    $s = New-Summary "gitleaks"
    if (-not $Gitleaks) { return $s }
    $out = Join-Path (Get-ResultsDir $projectPath) "gitleaks.json"
    if (Test-Path $out) { Remove-Item $out -Force -Confirm:$false }

    # v8.19+ uses 'git'/'dir' subcommands; older versions use 'detect'.
    $isRepo = Test-Path (Join-Path $projectPath ".git")
    if ($isRepo) {
        $code = Invoke-Tool $Gitleaks @("git", $projectPath, "--report-format", "json", "--report-path", $out, "--exit-code", "0", "--no-banner")
        if ($code -ne 0) {
            Invoke-Tool $Gitleaks @("detect", "--source", $projectPath, "--report-format", "json", "--report-path", $out, "--exit-code", "0", "--no-banner") | Out-Null
        }
    } else {
        $code = Invoke-Tool $Gitleaks @("dir", $projectPath, "--report-format", "json", "--report-path", $out, "--exit-code", "0", "--no-banner")
        if ($code -ne 0) {
            Invoke-Tool $Gitleaks @("detect", "--source", $projectPath, "--no-git", "--report-format", "json", "--report-path", $out, "--exit-code", "0", "--no-banner") | Out-Null
        }
    }

    $s.ran = $true
    $leaks = Read-Json $out
    if ($leaks) {
        foreach ($l in @($leaks)) {
            # Any committed/working-tree secret is HIGH by definition.
            $s.counts.HIGH++
            $s.findings += @{
                severity = "HIGH"; rule = $l.RuleID
                location = "$($l.File):$($l.StartLine)"
                detail   = $l.Description
            }
        }
    }
    return $s
}

# --- Semgrep (SAST) --------------------------------------------------------------
function Invoke-Sast([string]$projectPath) {
    $s = New-Summary "semgrep"
    if (-not $Semgrep) { return $s }
    $out = Join-Path (Get-ResultsDir $projectPath) "semgrep.json"

    # p/security-audit: registry security ruleset that works with metrics off
    # ("auto" config refuses to run without metrics).
    $code = Invoke-Tool $Semgrep @("scan", "--config", "p/security-audit", "--json", "--output", $out, "--quiet", "--metrics=off",
        "--exclude", ".factory", "--exclude", "node_modules", "--exclude", "tests", $projectPath)
    if (-not (Test-Path $out)) { Write-Warning "semgrep produced no output (exit $code)"; return $s }

    $s.ran = $true
    $report = Read-Json $out
    if ($report -and $report.results) {
        foreach ($r in $report.results) {
            $sev = switch ($r.extra.severity) {
                "ERROR"   { "HIGH" }
                "WARNING" { "MEDIUM" }
                default   { "LOW" }
            }
            $s.counts[$sev]++
            $s.findings += @{
                severity = $sev; rule = $r.check_id
                location = "$($r.path):$($r.start.line)"
                detail   = ($r.extra.message -split "`n")[0]
            }
        }
    }
    return $s
}

# --- Trivy (dependency CVEs + license compliance) ---------------------------------
function Invoke-Deps([string]$projectPath) {
    $s = New-Summary "trivy"
    if (-not $Trivy) { return $s }
    $out = Join-Path (Get-ResultsDir $projectPath) "trivy.json"

    $code = Invoke-Tool $Trivy @("fs", "--scanners", "vuln,license,misconfig", "--format", "json", "--output", $out,
        "--skip-dirs", ".factory,node_modules", "--quiet", $projectPath)
    if (-not (Test-Path $out)) { Write-Warning "trivy produced no output (exit $code)"; return $s }

    $s.ran = $true
    $report = Read-Json $out
    if ($report -and $report.Results) {
        foreach ($res in $report.Results) {
            foreach ($v in @($res.Vulnerabilities)) {
                if (-not $v) { continue }
                $sev = $v.Severity.ToUpper(); if (-not $s.counts.ContainsKey($sev)) { $sev = "LOW" }
                $s.counts[$sev]++
                $s.findings += @{
                    severity = $sev; rule = $v.VulnerabilityID
                    location = "$($res.Target) -> $($v.PkgName)@$($v.InstalledVersion)"
                    detail   = "$($v.Title) (fixed: $($v.FixedVersion))"
                }
            }
            foreach ($lic in @($res.Licenses)) {
                if (-not $lic) { continue }
                $sev = $lic.Severity.ToUpper(); if (-not $s.counts.ContainsKey($sev)) { $sev = "LOW" }
                $s.counts[$sev]++
                $s.findings += @{
                    severity = $sev; rule = "license:$($lic.Name)"
                    location = "$($res.Target) -> $($lic.PkgName)"
                    detail   = "License $($lic.Name) - category $($lic.Category)"
                }
            }
            foreach ($m in @($res.Misconfigurations)) {
                if (-not $m) { continue }
                $sev = $m.Severity.ToUpper(); if (-not $s.counts.ContainsKey($sev)) { $sev = "LOW" }
                $s.counts[$sev]++
                $s.findings += @{
                    severity = $sev; rule = $m.ID
                    location = $res.Target
                    detail   = $m.Title
                }
            }
        }
    }
    return $s
}

# --- OWASP ZAP (DAST against the running app) --------------------------------------
function Invoke-Dast([string]$url, [string]$projectPath) {
    $s = New-Summary "zap"
    if (-not $Zap -or -not $Java) { return $s }
    $resultsDir = Get-ResultsDir $projectPath
    $zapHome    = Join-Path $env:TEMP "factory-zap-home"
    if (-not (Test-Path $zapHome)) { New-Item -ItemType Directory -Force $zapHome | Out-Null }

    # Baseline-style plan: spider (capped) + passive scan + JSON report. No active
    # attack by default - generated apps run on the developer's machine.
    $plan = Join-Path $resultsDir "zap-plan.yaml"
    @"
env:
  contexts:
    - name: target
      urls: ["$url"]
  parameters:
    failOnError: false
jobs:
  - type: spider
    parameters:
      context: target
      maxDuration: 2
  - type: passiveScan-wait
    parameters:
      maxDuration: 3
  - type: report
    parameters:
      template: traditional-json
      reportDir: $resultsDir
      reportFile: zap.json
"@ | Set-Content -Path $plan -Encoding UTF8

    $zapJson = Join-Path $resultsDir "zap.json"
    if (Test-Path $zapJson) { Remove-Item $zapJson -Force -Confirm:$false }
    # Run from the ZAP install dir - the jar resolves lib/ and plugin/ relatively.
    Push-Location (Split-Path $Zap -Parent)
    try     { $code = Invoke-Tool $Java @("-Xmx1024m", "-jar", $Zap, "-cmd", "-silent", "-dir", $zapHome, "-autorun", $plan) }
    finally { Pop-Location }
    if (-not (Test-Path $zapJson)) { Write-Warning "ZAP produced no report (exit $code)"; return $s }

    $s.ran = $true
    $report = Read-Json $zapJson
    foreach ($site in @($report.site)) {
        foreach ($a in @($site.alerts)) {
            if (-not $a) { continue }
            $sev = switch ([int]$a.riskcode) {
                3 { "HIGH" } 2 { "MEDIUM" } 1 { "LOW" } default { "INFO" }
            }
            $s.counts[$sev]++
            $s.findings += @{
                severity = $sev; rule = $a.alertRef
                location = @($a.instances)[0].uri
                detail   = $a.name
            }
        }
    }
    return $s
}

# --- Pre-commit hook (Gitleaks blocks accidental commits) ---------------------------
function Install-Hook([string]$projectPath) {
    $hooksDir = Join-Path $projectPath ".git\hooks"
    if (-not (Test-Path (Join-Path $projectPath ".git"))) {
        Write-Error "Not a git repository: $projectPath"; exit 1
    }
    if (-not (Test-Path $hooksDir)) { New-Item -ItemType Directory -Force $hooksDir | Out-Null }
    $hook = Join-Path $hooksDir "pre-commit"
    # Embed the resolved gitleaks path (forward slashes for sh); fall back to PATH.
    $glPath = ""
    if ($Gitleaks) { $glPath = $Gitleaks -replace "\\", "/" }
    @"
#!/bin/sh
# Installed by the factory security stack: block commits containing secrets.
#
# Distinguishes THREE outcomes, because conflating them is dangerous:
#   clean                -> commit proceeds
#   leak found (exit 1)  -> blocked, and says so
#   scanner cannot run   -> blocked, and says THAT instead of crying "secret"
# Reporting a broken tool as a leak trains people to ignore the warning.
GITLEAKS="$glPath"
[ -x "`$GITLEAKS" ] || GITLEAKS=`$(command -v gitleaks)

run_native() {
  [ -n "`$GITLEAKS" ] || return 127
  "`$GITLEAKS" git --staged --no-banner --exit-code 1
}

# Fallback: Docker is already a factory dependency, and containers are not
# subject to Windows Smart App Control - which blocks the unsigned gitleaks.exe
# outright (exit 126). This keeps the scan real instead of skipping it.
run_docker() {
  command -v docker >/dev/null 2>&1 || return 127
  # MSYS_NO_PATHCONV=1: Git Bash rewrites the container-side paths, turning
  # -w /repo into C:/Program Files/Git/repo, which fails with exit 125.
  # pwd -W gives Docker Desktop the Windows path it needs for the mount.
  MSYS_NO_PATHCONV=1 docker run --rm \
    -v "`$(pwd -W 2>/dev/null || pwd):/repo" -w /repo \
    zricethezav/gitleaks:latest \
    git --staged --no-banner --exit-code 1
}

run_native
rc=`$?

if [ `$rc -eq 0 ]; then exit 0; fi
if [ `$rc -eq 1 ]; then
  echo "gitleaks: SECRET DETECTED - commit blocked. Remove the secret, or add a"
  echo "          gitleaks allowlist entry if it is a documented false positive."
  exit 1
fi

# Anything else (126 cannot-execute, 127 not-found, policy block) = the scanner
# never ran. Try Docker before giving up.
echo "gitleaks: native scanner unavailable (exit `$rc) - retrying via Docker..."
run_docker
rc=`$?

if [ `$rc -eq 0 ]; then exit 0; fi
if [ `$rc -eq 1 ]; then
  echo "gitleaks: SECRET DETECTED (via Docker) - commit blocked."
  exit 1
fi

echo "gitleaks: SCANNER COULD NOT RUN (exit `$rc). This is NOT a secret detection -"
echo "          the scan simply did not happen, so the commit is blocked rather"
echo "          than let through unscanned."
echo "          Common cause on Windows: Smart App Control blocks the unsigned"
echo "          gitleaks.exe. Fix by making Docker available (the fallback above)"
echo "          or installing a signed gitleaks build."
exit 1
"@ | Set-Content -Path $hook -Encoding ASCII
    Write-Host "pre-commit hook installed at $hook"
}

# --- Consolidated report --------------------------------------------------------
function Write-Report([string]$projectPath, [object[]]$summaries, [string]$dastUrl) {
    $resultsDir = Get-ResultsDir $projectPath
    $reportPath = Join-Path $resultsDir "security-report.md"
    $lines = @()
    $lines += "# Security Report"
    $lines += ""
    $lines += "- Project: ``$projectPath``"
    $lines += "- Date: $(Get-Date -Format 'yyyy-MM-dd HH:mm')"
    if ($dastUrl) { $lines += "- DAST target: $dastUrl" }
    $lines += "- Gate (fails build): $($FailOn -join ', ')"
    $lines += ""
    $lines += "| Tool | Purpose | Status | Critical | High | Medium | Low |"
    $lines += "|---|---|---|---|---|---|---|"
    $purpose = @{ gitleaks = "Secrets"; semgrep = "SAST (first-party code)"; trivy = "Dependency CVEs + licenses"; zap = "DAST (running app)" }
    foreach ($s in $summaries) {
        $status = "SKIPPED"; if ($s.ran) { $status = "ran" }
        $c = $s.counts
        $lines += "| $($s.tool) | $($purpose[$s.tool]) | $status | $($c.CRITICAL) | $($c.HIGH) | $($c.MEDIUM) | $($c.LOW) |"
    }
    foreach ($s in $summaries) {
        if (-not $s.ran -or $s.findings.Count -eq 0) { continue }
        $lines += ""
        $lines += "## $($s.tool) findings"
        $lines += ""
        $lines += "| Severity | Rule | Location | Detail |"
        $lines += "|---|---|---|---|"
        $ordered = $s.findings | Sort-Object { switch ($_.severity) { "CRITICAL" {0} "HIGH" {1} "MEDIUM" {2} "LOW" {3} default {4} } }
        foreach ($f in ($ordered | Select-Object -First 40)) {
            $detail = "$($f.detail)" -replace '\|', '\|'
            $lines += "| $($f.severity) | $($f.rule) | ``$($f.location)`` | $detail |"
        }
        if ($s.findings.Count -gt 40) { $lines += ""; $lines += "_...and $($s.findings.Count - 40) more (see JSON in this directory)._" }
    }
    $lines -join "`n" | Set-Content -Path $reportPath -Encoding UTF8
    Write-Host "Report: $reportPath"
}

# ------------------------------------------------------------------------------
switch ($Command.ToLower()) {

    "test" {
        $tools = @(
            @{ name = "gitleaks (secrets)";              path = $Gitleaks },
            @{ name = "semgrep  (SAST)";                 path = $Semgrep },
            @{ name = "trivy    (deps CVEs + licenses)"; path = $Trivy },
            @{ name = "zap      (DAST)";                 path = $Zap }
        )
        if ($Zap -and -not $Java) {
            Write-Host "WARNING zap is installed but no Java 17+ found - install one: winget install EclipseAdoptium.Temurin.21.JRE"
        }
        $missing = 0
        foreach ($t in $tools) {
            if ($t.path) { Write-Host "OK      $($t.name)  -> $($t.path)" }
            else         { Write-Host "MISSING $($t.name)  -> see .claude/security/README.md"; $missing++ }
        }
        if ($missing -eq 0) { Write-Host "All scanners ready." } else { Write-Host "$missing scanner(s) missing - those scans will be SKIPPED." }
    }

    "secrets" { $s = Invoke-Secrets $Rest[0]; Write-SummaryLine $s }
    "sast"    { $s = Invoke-Sast    $Rest[0]; Write-SummaryLine $s }
    "deps"    { $s = Invoke-Deps    $Rest[0]; Write-SummaryLine $s }

    "dast" {
        if (-not $Rest[0] -or -not $Rest[1]) { Write-Error "Usage: scan.ps1 dast <url> <projectPath>"; exit 1 }
        $s = Invoke-Dast $Rest[0] $Rest[1]; Write-SummaryLine $s
    }

    "install-hook" { Install-Hook $Rest[0] }

    "all" {
        $projectPath = $Rest[0]
        $dastUrl     = $Rest[1]
        if (-not $projectPath) { Write-Error "Usage: scan.ps1 all <projectPath> [dastUrl]"; exit 1 }

        $summaries = @()
        Write-Host "[1/4] Gitleaks (secrets)..."
        $summaries += Invoke-Secrets $projectPath; Write-SummaryLine $summaries[-1]
        Write-Host "[2/4] Semgrep (SAST)..."
        $summaries += Invoke-Sast $projectPath;    Write-SummaryLine $summaries[-1]
        Write-Host "[3/4] Trivy (dependencies + licenses)..."
        $summaries += Invoke-Deps $projectPath;    Write-SummaryLine $summaries[-1]
        if ($dastUrl) {
            Write-Host "[4/4] OWASP ZAP (DAST) against $dastUrl..."
            $summaries += Invoke-Dast $dastUrl $projectPath; Write-SummaryLine $summaries[-1]
        } else {
            Write-Host "[4/4] ZAP skipped - no target URL supplied."
        }

        Write-Report $projectPath $summaries $dastUrl

        $gateHits = 0
        foreach ($s in $summaries) { foreach ($sev in $FailOn) { $gateHits += $s.counts[$sev] } }
        $skipped = @($summaries | Where-Object { -not $_.ran }).Count
        if ($gateHits -gt 0) {
            Write-Host "VERDICT: FAIL - $gateHits finding(s) at gated severities ($($FailOn -join '/'))"
            exit 1
        }
        Write-Host "VERDICT: PASS - no findings at gated severities ($skipped scanner(s) skipped)"
    }

    default {
        Write-Error "Unknown command: $Command. Run with 'test' or see .claude/security/README.md for the command list."
        exit 1
    }
}
