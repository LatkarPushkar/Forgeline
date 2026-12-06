# =====================================================================
# Factory PostHog client - product analytics for generated apps.
# =====================================================================
# Usage:
#   posthog.ps1 test                 Verify ingestion (project key) and, when a
#                                    personal API key is set, the management API
#   posthog.ps1 capture <event> [k=v ...]
#                                    Send one event (distinct_id "factory") -
#                                    used for smoke checks, never by apps
#   posthog.ps1 url                  Print the PostHog app URL
#
# Config (.claude/posthog/config.local.ps1, gitignored):
#   POSTHOG_HOST          app host, e.g. https://us.posthog.com
#   POSTHOG_INGEST_HOST   ingestion host, e.g. https://us.i.posthog.com
#   POSTHOG_PROJECT_KEY   public project API key (phc_...) - safe for clients
#   POSTHOG_PERSONAL_KEY  optional personal API key (phx_...) for management
#
# Generated apps NEVER read this config - they get the project key at runtime
# through their own env (POSTHOG_KEY/POSTHOG_HOST -> /api/bootstrap). This
# client exists for pre-flight verification and orchestrator smoke events.
# Rules: ASCII only; all PostHog API calls go through this script.
# =====================================================================

param(
    [Parameter(Mandatory = $true, Position = 0)][string]$Command,
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$Args
)

$ErrorActionPreference = "Stop"

$localConfig = Join-Path $PSScriptRoot "config.local.ps1"
if (Test-Path $localConfig) { . $localConfig }

function Assert-Env {
    if (-not $env:POSTHOG_INGEST_HOST -or -not $env:POSTHOG_PROJECT_KEY) {
        Write-Error "POSTHOG_INGEST_HOST / POSTHOG_PROJECT_KEY not set. Copy config.local.ps1.example to config.local.ps1 and fill in (see README.md)."
        exit 1
    }
}

function Send-Capture([string]$EventName, [hashtable]$Props) {
    Assert-Env
    $body = @{
        api_key     = $env:POSTHOG_PROJECT_KEY
        event       = $EventName
        distinct_id = "factory"
        properties  = $Props
    } | ConvertTo-Json -Depth 10
    return Invoke-RestMethod -Uri "$($env:POSTHOG_INGEST_HOST)/capture/" -Method POST -ContentType "application/json" -Body $body
}

switch ($Command.ToLower()) {

    "test" {
        Assert-Env
        $r = Send-Capture "factory_connection_test" @{ source = "posthog.ps1" }
        if ($r.status -eq 1 -or $r.status -eq "Ok") {
            Write-Host "OK - ingestion accepted a test event at $($env:POSTHOG_INGEST_HOST)"
        } else {
            Write-Host "OK - ingestion responded: $($r | ConvertTo-Json -Compress)"
        }
        if ($env:POSTHOG_PERSONAL_KEY -and $env:POSTHOG_HOST) {
            try {
                $me = Invoke-RestMethod -Uri "$($env:POSTHOG_HOST)/api/users/@me/" -Headers @{ Authorization = "Bearer $($env:POSTHOG_PERSONAL_KEY)" }
                Write-Host "OK - management API authenticated as $($me.email)"
            } catch {
                Write-Host "WARN - personal API key rejected (management API unavailable; ingestion still works)"
            }
        } else {
            Write-Host "NOTE - no personal API key configured (optional; only needed for management calls)"
        }
    }

    "capture" {
        $eventName = $Args[0]
        if (-not $eventName) { Write-Error "Usage: capture <event> [key=value ...]"; exit 1 }
        $props = @{ source = "factory-orchestrator" }
        foreach ($pair in ($Args | Select-Object -Skip 1)) {
            $kv = $pair -split "=", 2
            if ($kv.Count -eq 2) { $props[$kv[0]] = $kv[1] }
        }
        Send-Capture $eventName $props | Out-Null
        Write-Host "Event captured: $eventName"
    }

    "url" {
        if ($env:POSTHOG_HOST) { Write-Host $env:POSTHOG_HOST } else { Write-Host "https://us.posthog.com" }
    }

    default {
        Write-Error "Unknown command '$Command'. Commands: test, capture, url. See README.md."
        exit 1
    }
}
