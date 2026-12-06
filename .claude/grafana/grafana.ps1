# ==============================================================================
# Factory Grafana Client - thin PowerShell wrapper over Grafana Cloud:
#   - Loki push API   (pipeline events -> Grafana Cloud Logs)
#   - Grafana HTTP API (dashboards, annotations)
#
# Every factory Grafana operation goes through this one script so the
# orchestrator and agents never hand-roll HTTP calls and secrets never appear
# on a command line (tool inputs are logged to factory-audit.log).
#
# Usage:
#   ./grafana.ps1 <command> [args...]
#
# Commands:
#   test                                Verify Grafana API + Loki push access
#   event <project> <event> [k=v ...]   Push a pipeline event to Loki
#                                       (e.g. event todo-app phase_complete phase=4b tests_passed=12)
#   annotate <text> [tag1,tag2]         Create a Grafana annotation (marks a moment
#                                       on time-series panels; default tag: factory)
#   dashboard <path-to-json> [folderUid]  Create/update a dashboard from a JSON file
#                                       (optionally into a folder)
#   ensure-folder <title> [uid]         Create a dashboard folder if missing
#                                       (idempotent), prints its uid
#   app-dashboard <project>             Provision the project's OWN folder
#                                       ("Project - <name>") with its app dashboard
#                                       (app-overview.json) and its per-project
#                                       pipeline dashboard (project-pipeline.json)
#   setup-dashboards                    Provision the factory pipeline dashboard
#                                       into the shared "Software Factory" folder
#
# Auth (set these in config.local.ps1 - see README.md):
#   $env:GRAFANA_URL         your stack, e.g. https://yourstack.grafana.net
#   $env:GRAFANA_TOKEN       service account token (dashboards + annotations)
#   $env:GRAFANA_LOKI_URL    Loki push host, e.g. https://logs-prod-028.grafana.net
#   $env:GRAFANA_LOKI_USER   numeric Loki user id from the Grafana Cloud portal
#   $env:GRAFANA_LOKI_TOKEN  access policy token with logs:write
# ==============================================================================

param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Command,

    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$Args
)

$ErrorActionPreference = "Stop"

# --- Load optional local config (gitignored) so env vars can be set once -------
$localConfig = Join-Path $PSScriptRoot "config.local.ps1"
if (Test-Path $localConfig) { . $localConfig }

function Assert-Env([string[]]$vars) {
    $missing = @()
    foreach ($v in $vars) {
        if (-not (Get-Item "env:$v" -ErrorAction SilentlyContinue)) { $missing += $v }
    }
    if ($missing.Count -gt 0) {
        Write-Error "Missing required env vars: $($missing -join ', '). See .claude/grafana/README.md"
        exit 1
    }
}

$GrafanaVars = @("GRAFANA_URL", "GRAFANA_TOKEN")
$LokiVars    = @("GRAFANA_LOKI_URL", "GRAFANA_LOKI_USER", "GRAFANA_LOKI_TOKEN")

function Invoke-Grafana {
    param([string]$Method, [string]$Path, [object]$Body = $null)
    Assert-Env $GrafanaVars
    $base    = $env:GRAFANA_URL.TrimEnd("/")
    $headers = @{ Authorization = "Bearer $($env:GRAFANA_TOKEN)"; "Content-Type" = "application/json"; Accept = "application/json" }
    try {
        if ($Body) {
            # PS 5.1 sends string bodies as Latin-1; encode explicitly so
            # unicode (em dashes in titles etc.) survives as UTF-8.
            $json  = $Body | ConvertTo-Json -Depth 50
            $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
            $h = @{} + $headers
            $h["Content-Type"] = "application/json; charset=utf-8"
            return Invoke-RestMethod -Uri "$base$Path" -Method $Method -Headers $h -Body $bytes
        }
        return Invoke-RestMethod -Uri "$base$Path" -Method $Method -Headers $headers
    }
    catch {
        $detail = ""
        if ($_.Exception.Response) {
            try {
                $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
                $detail = $reader.ReadToEnd()
            } catch {}
        }
        Write-Error "Grafana API $Method $Path failed: $($_.Exception.Message)`n$detail"
        exit 1
    }
}

# Push one log line to Grafana Cloud Loki. Labels keep cardinality low:
# job=factory plus whatever is passed in.
function Push-Loki {
    param([hashtable]$Labels, [string]$Line)
    Assert-Env $LokiVars
    $Labels["job"] = "factory"
    $pair = "$($env:GRAFANA_LOKI_USER):$($env:GRAFANA_LOKI_TOKEN)"
    $b64  = [System.Convert]::ToBase64String([System.Text.Encoding]::ASCII.GetBytes($pair))
    $headers = @{ Authorization = "Basic $b64"; "Content-Type" = "application/json" }
    $tsNs = ([System.DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) * 1000000
    $body = @{
        streams = @(
            @{
                stream = $Labels
                values = @(, @("$tsNs", $Line))
            }
        )
    } | ConvertTo-Json -Depth 10
    $uri = "$($env:GRAFANA_LOKI_URL.TrimEnd('/'))/loki/api/v1/push"
    try {
        Invoke-RestMethod -Uri $uri -Method POST -Headers $headers -Body $body | Out-Null
    }
    catch {
        $detail = ""
        if ($_.Exception.Response) {
            try {
                $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
                $detail = $reader.ReadToEnd()
            } catch {}
        }
        Write-Error "Loki push failed: $($_.Exception.Message)`n$detail"
        exit 1
    }
}

# Folder uid must be alphanumeric/dash, <= 40 chars. Returns $true/$false.
# Uses /api/search (not GET /api/folders/{uid}) because Grafana Cloud service
# account tokens can 403 on the by-uid read while search lists the folder fine.
function Test-GrafanaFolderExists([string]$Uid) {
    Assert-Env $GrafanaVars
    $base    = $env:GRAFANA_URL.TrimEnd("/")
    $headers = @{ Authorization = "Bearer $($env:GRAFANA_TOKEN)"; Accept = "application/json" }
    try {
        $found = Invoke-RestMethod -Uri "$base/api/search?type=dash-folder" -Method GET -Headers $headers
        return (@($found | Where-Object { $_.uid -eq $Uid }).Count -gt 0)
    } catch { return $false }
}

# Create the folder only if missing (idempotent) and return its uid.
function Confirm-GrafanaFolder([string]$Title, [string]$Uid) {
    if (-not (Test-GrafanaFolderExists $Uid)) {
        Invoke-Grafana -Method POST -Path "/api/folders" -Body @{ uid = $Uid; title = $Title } | Out-Null
        Write-Host "Folder created: $Title ($Uid)"
    }
    return $Uid
}

# Per-project folder: every generated project gets its own dashboard folder.
function Get-ProjectFolderUid([string]$Project) {
    $uid = "factory-$($Project.ToLower())" -replace "[^a-z0-9-]", "-"
    if ($uid.Length -gt 40) { $uid = $uid.Substring(0, 40).TrimEnd("-") }
    return $uid
}

function Publish-Dashboard {
    param([string]$JsonPath, [string]$ReplaceProject = $null, [string]$FolderUid = $null)
    if (-not (Test-Path $JsonPath)) {
        Write-Error "Dashboard file not found: $JsonPath"
        exit 1
    }
    $raw = Get-Content $JsonPath -Raw
    if ($ReplaceProject) { $raw = $raw -replace "__PROJECT__", $ReplaceProject }
    $dash = $raw | ConvertFrom-Json
    # ConvertFrom-Json -> PSCustomObject round-trips fine through ConvertTo-Json
    $payload = @{ dashboard = $dash; overwrite = $true; message = "factory: provisioned $(Split-Path $JsonPath -Leaf)" }
    if ($FolderUid) { $payload.folderUid = $FolderUid }
    $result = Invoke-Grafana -Method POST -Path "/api/dashboards/db" -Body $payload
    Write-Host "$($result.status): $($env:GRAFANA_URL.TrimEnd('/'))$($result.url)"
}

$DashboardDir = Join-Path $PSScriptRoot "dashboards"

# ------------------------------------------------------------------------------
switch ($Command.ToLower()) {

    "test" {
        Assert-Env ($GrafanaVars + $LokiVars)
        $org = Invoke-Grafana -Method GET -Path "/api/org"
        Write-Host "OK - Grafana API reachable (org: $($org.name))"
        Push-Loki -Labels @{ event = "connection_test" } -Line "event=connection_test source=grafana.ps1"
        Write-Host "OK - Loki push accepted (query {job=`"factory`"} in Explore to see it)"
    }

    "event" {
        $project = $Args[0]
        $evt     = $Args[1]
        if (-not $project -or -not $evt) {
            Write-Error "Usage: grafana.ps1 event <project> <event> [key=value ...]"
            exit 1
        }
        $extra = ""
        $labels = @{ project = $project; event = $evt }
        if ($Args.Count -gt 2) {
            $kvs = $Args[2..($Args.Count - 1)]
            $extra = " " + ($kvs -join " ")
            # Promote slice/epic/story to Loki LABELS (low cardinality) so the
            # dashboard can offer drill-down template variables + group by them.
            foreach ($kv in $kvs) {
                $p = $kv -split "=", 2
                if ($p.Count -eq 2 -and @("slice", "epic", "story") -contains $p[0] -and $p[1]) {
                    $labels[$p[0]] = $p[1]
                }
            }
        }
        $line = "event=$evt project=$project$extra"
        Push-Loki -Labels $labels -Line $line
        Write-Host "Event pushed: $line"
    }

    "token-budget" {
        # Compute + push a token_budget snapshot: queries Loki for the actual
        # tokens spent (agent_run) and pushes estimated/actual/consumed%/remaining
        # so the dashboard panels are single plain queries (no fragile
        # cross-query expressions). Usage: token-budget <project> <estimatedTokens>
        $project = $Args[0]
        $estimated = [double]$Args[1]
        if (-not $project -or $estimated -le 0) { Write-Error "Usage: token-budget <project> <estimatedTokens>"; exit 1 }
        Assert-Env @("GRAFANA_URL", "GRAFANA_TOKEN")
        # Loki max lookback is 31d - use 30d (a sprint fits comfortably).
        $expr = "sum(sum_over_time({job=`"factory`", project=`"$project`", event=`"agent_run`"} | logfmt | unwrap tokens [30d]))"
        $body = @{ queries = @(@{ refId = "A"; datasource = @{ type = "loki"; uid = "grafanacloud-logs" }; expr = $expr; queryType = "instant" }); from = "now-30d"; to = "now" }
        $actual = 0
        try {
            $r = Invoke-Grafana -Method POST -Path "/api/ds/query" -Body $body
            $v = $r.results.A.frames[0].data.values[1][-1]
            if ($v) { $actual = [double]$v }
        } catch { Write-Host "WARN - could not read actual from Loki; pushing with actual=0" }
        $consumed = if ($estimated -gt 0) { [Math]::Round(100 * $actual / $estimated, 1) } else { 0 }
        $remaining = [long]($estimated - $actual)
        $line = "event=token_budget project=$project estimated=$([long]$estimated) actual=$([long]$actual) consumed_pct=$consumed remaining=$remaining"
        Push-Loki -Labels @{ project = $project; event = "token_budget" } -Line $line
        Write-Host "Token budget pushed: est=$([long]$estimated) actual=$([long]$actual) consumed=$consumed% remaining=$remaining"
    }

    "annotate" {
        $text = $Args[0]
        if (-not $text) {
            Write-Error "Usage: grafana.ps1 annotate <text> [tag1,tag2]"
            exit 1
        }
        $tags = @("factory")
        if ($Args[1]) { $tags += ($Args[1] -split ",") }
        $nowMs = [System.DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $body = @{ text = $text; tags = $tags; time = $nowMs }
        Invoke-Grafana -Method POST -Path "/api/annotations" -Body $body | Out-Null
        Write-Host "Annotation created: $text [$($tags -join ', ')]"
    }

    "dashboard" {
        Publish-Dashboard -JsonPath $Args[0] -FolderUid $Args[1]
    }

    "ensure-folder" {
        $title = $Args[0]
        if (-not $title) {
            Write-Error "Usage: grafana.ps1 ensure-folder <title> [uid]"
            exit 1
        }
        $uid = if ($Args[1]) { $Args[1] } else { Get-ProjectFolderUid $title }
        Write-Host (Confirm-GrafanaFolder $title $uid)
    }

    "app-dashboard" {
        # Provisions the project's OWN Grafana folder and both of its dashboards:
        # the app metrics dashboard and the per-project pipeline events dashboard.
        $project = $Args[0]
        if (-not $project) {
            Write-Error "Usage: grafana.ps1 app-dashboard <project>"
            exit 1
        }
        $slug = $project.ToLower()
        $uid  = Confirm-GrafanaFolder "Project - $slug" (Get-ProjectFolderUid $slug)
        Publish-Dashboard -JsonPath (Join-Path $DashboardDir "app-overview.json") -ReplaceProject $slug -FolderUid $uid
        $projPipeline = Join-Path $DashboardDir "project-pipeline.json"
        if (Test-Path $projPipeline) {
            Publish-Dashboard -JsonPath $projPipeline -ReplaceProject $slug -FolderUid $uid
        }
    }

    "setup-dashboards" {
        $uid = Confirm-GrafanaFolder "Software Factory" "software-factory"
        Publish-Dashboard -JsonPath (Join-Path $DashboardDir "factory-pipeline.json") -FolderUid $uid
    }

    default {
        Write-Error "Unknown command: $Command. Run with 'test' or see .claude/grafana/README.md for the command list."
        exit 1
    }
}
