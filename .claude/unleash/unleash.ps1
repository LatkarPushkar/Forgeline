# ==============================================================================
# Factory Unleash Client - thin PowerShell wrapper over the Unleash Admin API.
#
# Every factory flag operation goes through this one script so the orchestrator
# and agents never hand-roll HTTP calls. The server itself is installed once
# per cluster by `cicd.ps1 flags` (namespace factory-flags).
#
# Unleash OSS has a single project ("default"), so per-factory-project grouping
# uses flag NAME PREFIXES: a plan flag `ff_page_composer` for project
# `editorial-cms` becomes the Unleash feature `editorial-cms.ff_page_composer`.
#
# Usage:
#   ./unleash.ps1 <command> [args...]
#
# Commands:
#   test                                    Verify server health + admin token
#   ensure-flag <project> <ff_name> [description] [on|off]
#                                           Create the flag if missing
#                                           (idempotent); 'on' also enables it
#                                           in the development environment
#   enable  <project> <ff_name> [env] [rollout%]
#                                           Enable with a gradual-rollout
#                                           strategy (default env development,
#                                           default rollout 100)
#   disable <project> <ff_name> [env]       Turn the flag off in an environment
#   list    <project>                       List the project's flags + state
#   snapshot <project>                      Print one logfmt line per flag+env
#                                           (state + rollout %) and a summary
#                                           line - the orchestrator relays these
#                                           to Grafana Loki as flag telemetry
#   url                                     Print the Unleash UI URL
#
# Auth (set in config.local.ps1 - see README.md; cicd.ps1 flags prints them):
#   $env:UNLEASH_URL          e.g. http://192.168.49.2:30242
#   $env:UNLEASH_ADMIN_TOKEN  admin API token
# ==============================================================================

param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Command,

    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$Args
)

$ErrorActionPreference = "Stop"

$localConfig = Join-Path $PSScriptRoot "config.local.ps1"
if (Test-Path $localConfig) { . $localConfig }

function Assert-Env {
    if (-not $env:UNLEASH_URL -or -not $env:UNLEASH_ADMIN_TOKEN) {
        Write-Error "Missing UNLEASH_URL / UNLEASH_ADMIN_TOKEN. Run 'cicd.ps1 flags' and copy its output into .claude/unleash/config.local.ps1"
        exit 1
    }
    Ensure-Tunnel
}

# On Windows the minikube docker driver's node IP is not host-routable, so the
# host URL is 127.0.0.1:<port> behind a kubectl port-forward. Start that tunnel
# transparently if the port isn't listening yet (the child process outlives
# this script - subsequent calls find the port open).
function Ensure-Tunnel {
    $u = [System.Uri]$env:UNLEASH_URL
    if ($u.Host -ne "127.0.0.1" -and $u.Host -ne "localhost") { return }
    $probe = New-Object System.Net.Sockets.TcpClient
    try {
        $ok = $probe.ConnectAsync($u.Host, $u.Port).Wait(1500)
        if ($ok -and $probe.Connected) { return }
    } catch {} finally { $probe.Dispose() }

    $kubectl = $null
    $cmd = Get-Command kubectl -ErrorAction SilentlyContinue
    if ($cmd) { $kubectl = $cmd.Source }
    foreach ($p in @("$env:LOCALAPPDATA\Microsoft\WinGet\Links\kubectl.exe", "$env:ProgramFiles\Docker\Docker\resources\bin\kubectl.exe")) {
        if (-not $kubectl -and (Test-Path $p)) { $kubectl = $p }
    }
    if (-not $kubectl) { Write-Error "Port $($u.Port) is not listening and kubectl was not found to start the tunnel."; exit 1 }

    Start-Process -FilePath $kubectl -ArgumentList @("port-forward", "-n", "factory-flags", "svc/unleash", "$($u.Port):4242") -WindowStyle Hidden | Out-Null
    for ($i = 0; $i -lt 20; $i++) {
        Start-Sleep -Milliseconds 500
        $t = New-Object System.Net.Sockets.TcpClient
        try {
            if ($t.ConnectAsync($u.Host, $u.Port).Wait(1000) -and $t.Connected) { $t.Dispose(); return }
        } catch {} finally { $t.Dispose() }
    }
    Write-Error "Started kubectl port-forward but port $($u.Port) never came up. Is the Unleash pod running? (cicd.ps1 flags)"
    exit 1
}

function Invoke-Unleash {
    param([string]$Method, [string]$Path, [object]$Body = $null, [switch]$AllowConflict, [switch]$AllowNotFound)
    Assert-Env
    $uri = "$($env:UNLEASH_URL.TrimEnd('/'))$Path"
    $headers = @{ Authorization = $env:UNLEASH_ADMIN_TOKEN; "Content-Type" = "application/json"; Accept = "application/json" }
    try {
        if ($null -ne $Body) {
            $json  = $Body | ConvertTo-Json -Depth 10
            $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
            return Invoke-RestMethod -Uri $uri -Method $Method -Headers $headers -Body $bytes
        }
        return Invoke-RestMethod -Uri $uri -Method $Method -Headers $headers
    }
    catch {
        $resp = $_.Exception.Response
        $status = $null
        if ($resp) { try { $status = [int]$resp.StatusCode } catch {} }
        if ($AllowConflict -and $status -eq 409) { return $null }
        if ($AllowNotFound -and $status -eq 404) { return $null }
        $detail = ""
        if ($resp) {
            try {
                $reader = New-Object System.IO.StreamReader($resp.GetResponseStream())
                $detail = $reader.ReadToEnd()
            } catch {}
        }
        Write-Error "Unleash API $Method $Path failed: $($_.Exception.Message)`n$detail"
        exit 1
    }
}

function Get-FlagName([string]$Project, [string]$Flag) {
    if (-not $Project -or -not $Flag) { Write-Error "Project and flag name required."; exit 1 }
    return "$($Project.ToLower()).$($Flag.ToLower())"
}

# Add a gradual-rollout strategy (if none) and switch the env on.
function Enable-Flag([string]$Name, [string]$FlagEnv, [int]$Rollout) {
    $strategies = Invoke-Unleash -Method GET -Path "/api/admin/projects/default/features/$Name/environments/$FlagEnv/strategies"
    if (-not $strategies -or @($strategies).Count -eq 0) {
        $body = @{
            name       = "flexibleRollout"
            parameters = @{ rollout = "$Rollout"; stickiness = "default"; groupId = $Name }
        }
        Invoke-Unleash -Method POST -Path "/api/admin/projects/default/features/$Name/environments/$FlagEnv/strategies" -Body $body | Out-Null
    }
    else {
        # Update the first strategy's rollout to the requested percentage
        $sid = @($strategies)[0].id
        $body = @{
            name       = @($strategies)[0].name
            parameters = @{ rollout = "$Rollout"; stickiness = "default"; groupId = $Name }
        }
        Invoke-Unleash -Method PUT -Path "/api/admin/projects/default/features/$Name/environments/$FlagEnv/strategies/$sid" -Body $body | Out-Null
    }
    Invoke-Unleash -Method POST -Path "/api/admin/projects/default/features/$Name/environments/$FlagEnv/on" -Body @{} | Out-Null
}

# ------------------------------------------------------------------------------
switch ($Command.ToLower()) {

    "test" {
        Assert-Env
        $h = Invoke-Unleash -Method GET -Path "/health"
        $null = Invoke-Unleash -Method GET -Path "/api/admin/projects"
        Write-Host "OK - Unleash healthy ($($h.health)) and admin token accepted at $($env:UNLEASH_URL)"
    }

    "ensure-flag" {
        $name = Get-FlagName $Args[0] $Args[1]
        $desc = if ($Args[2]) { $Args[2] } else { "Factory flag for $($Args[0])" }
        $created = Invoke-Unleash -Method POST -Path "/api/admin/projects/default/features" -Body @{ name = $name; description = $desc; impressionData = $false } -AllowConflict
        if ($null -eq $created) { Write-Host "EXISTS $name" } else { Write-Host "CREATED $name" }
        if ("$($Args[3])".ToLower() -eq "on") {
            Enable-Flag $name "development" 100
            Write-Host "ENABLED $name (development, 100%)"
        }
    }

    "enable" {
        $name    = Get-FlagName $Args[0] $Args[1]
        $flagEnv = if ($Args[2]) { $Args[2] } else { "development" }
        $rollout = if ($Args[3]) { [int]$Args[3] } else { 100 }
        Enable-Flag $name $flagEnv $rollout
        Write-Host "ENABLED $name ($flagEnv, $rollout%)"
    }

    "disable" {
        $name    = Get-FlagName $Args[0] $Args[1]
        $flagEnv = if ($Args[2]) { $Args[2] } else { "development" }
        Invoke-Unleash -Method POST -Path "/api/admin/projects/default/features/$name/environments/$flagEnv/off" -Body @{} | Out-Null
        Write-Host "DISABLED $name ($flagEnv)"
    }

    "list" {
        $prefix = "$($Args[0].ToLower())."
        $all = Invoke-Unleash -Method GET -Path "/api/admin/projects/default/features"
        $mine = @($all.features | Where-Object { $_.name -like "$prefix*" })
        if ($mine.Count -eq 0) { Write-Host "No flags for project $($Args[0])"; break }
        foreach ($f in $mine) {
            $envs = ($f.environments | ForEach-Object { "$($_.name)=$(if ($_.enabled) { 'on' } else { 'off' })" }) -join " "
            Write-Host "$($f.name)  $envs"
        }
    }

    "snapshot" {
        # Parseable current state, one line per flag+environment:
        #   flag=<name> env=<env> state=<on|off> rollout=<pct|100>
        # then: total=<N> on=<X> off=<Y>   (on = enabled in development)
        $prefix = "$($Args[0].ToLower())."
        $all  = Invoke-Unleash -Method GET -Path "/api/admin/projects/default/features"
        $mine = @($all.features | Where-Object { $_.name -like "$prefix*" })
        $onCount = 0
        foreach ($f in $mine) {
            foreach ($e in $f.environments) {
                $state = if ($e.enabled) { "on" } else { "off" }
                $rollout = "100"
                $strategies = Invoke-Unleash -Method GET -Path "/api/admin/projects/default/features/$($f.name)/environments/$($e.name)/strategies" -AllowNotFound
                if ($strategies -and @($strategies).Count -gt 0) {
                    $p = @($strategies)[0].parameters
                    if ($p -and $p.rollout) { $rollout = "$($p.rollout)" }
                }
                Write-Host "flag=$($f.name) env=$($e.name) state=$state rollout=$rollout"
                if ($e.name -eq "development" -and $e.enabled) { $onCount++ }
            }
        }
        Write-Host "total=$($mine.Count) on=$onCount off=$($mine.Count - $onCount)"
    }

    "url" {
        Assert-Env
        Write-Host $env:UNLEASH_URL
    }

    default {
        Write-Error "Unknown command: $Command. Run with 'test' or see .claude/unleash/README.md for the command list."
        exit 1
    }
}
