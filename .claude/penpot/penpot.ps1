# =====================================================================
# Factory Penpot client - publishes each project's UX design documents
# to Penpot as one Penpot PROJECT per factory project with one FILE per
# design document.
# =====================================================================
# Usage:
#   penpot.ps1 test                              Verify URL + login
#   penpot.ps1 ensure-project <name>             Create the Penpot project if missing (idempotent), prints its id
#   penpot.ps1 publish <project> <title> <md>    Ensure file <title> in the project and fill it with the
#                                                markdown document (one text board per top-level section)
#   penpot.ps1 url <project>                     Print the project's dashboard URL
#
# Config: .claude/penpot/config.local.ps1 (gitignored) sets PENPOT_URL,
# PENPOT_EMAIL, PENPOT_PASSWORD. Auth is a login-with-password session
# cookie (Penpot's access-token header is not honored on the self-hosted
# RPC endpoints; the session cookie is). All Penpot API calls go through
# this script. Re-publishing updates the factory boards in place; the
# factory never deletes projects or human work.
# =====================================================================

param(
    [Parameter(Mandatory = $true, Position = 0)][string]$Command,
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$Args
)

$ErrorActionPreference = "Stop"

$localConfig = Join-Path $PSScriptRoot "config.local.ps1"
if (Test-Path $localConfig) { . $localConfig }

$script:Session = $null

function Assert-Env {
    if (-not $env:PENPOT_URL -or -not $env:PENPOT_EMAIL -or -not $env:PENPOT_PASSWORD) {
        Write-Error "PENPOT_URL / PENPOT_EMAIL / PENPOT_PASSWORD not set. Copy config.local.ps1.example to config.local.ps1 and fill in (see README.md)."
        exit 1
    }
}

# All Penpot RPC commands are POST /api/rpc/command/<name> with JSON in/out.
function Invoke-Penpot {
    param([string]$Rpc, [object]$Body = @{}, [switch]$Safe, [switch]$NoAuth)
    $uri = "$($env:PENPOT_URL)/api/rpc/command/$Rpc"
    $headers = @{ Accept = "application/json" }
    try {
        $json = $Body | ConvertTo-Json -Depth 40
        if ($NoAuth) {
            return Invoke-RestMethod -Uri $uri -Method POST -Headers $headers -ContentType "application/json" -Body $json -SessionVariable freshSession -OutVariable null
        }
        return Invoke-RestMethod -Uri $uri -Method POST -Headers $headers -ContentType "application/json" -Body $json -WebSession $script:Session
    } catch {
        if ($Safe) { return $null }
        $detail = ""
        $resp = $_.Exception.Response
        if ($resp) {
            try {
                $reader = New-Object System.IO.StreamReader($resp.GetResponseStream())
                $detail = $reader.ReadToEnd()
            } catch {}
        }
        Write-Error "Penpot RPC $Rpc failed: $($_.Exception.Message)`n$detail"
        exit 1
    }
}

# Establish a session cookie via login-with-password (once per invocation).
function Connect-Penpot {
    Assert-Env
    $uri = "$($env:PENPOT_URL)/api/rpc/command/login-with-password"
    $body = @{ email = $env:PENPOT_EMAIL; password = $env:PENPOT_PASSWORD } | ConvertTo-Json
    try {
        Invoke-RestMethod -Uri $uri -Method POST -Headers @{ Accept = "application/json" } -ContentType "application/json" -Body $body -SessionVariable sess | Out-Null
        $script:Session = $sess
    } catch {
        $detail = ""
        if ($_.Exception.Response) {
            try { $detail = (New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())).ReadToEnd() } catch {}
        }
        Write-Error "Penpot login failed for $($env:PENPOT_EMAIL): $($_.Exception.Message)`n$detail"
        exit 1
    }
}

function Get-DefaultTeam {
    $teams = Invoke-Penpot "get-teams"
    $t = $teams | Where-Object { $_.'is-default' -eq $true } | Select-Object -First 1
    if (-not $t) { $t = $teams | Select-Object -First 1 }
    if (-not $t) { Write-Error "No Penpot team visible."; exit 1 }
    return $t
}

function Get-ProjectByName([string]$Name) {
    $team = Get-DefaultTeam
    $projects = Invoke-Penpot "get-projects" @{ "team-id" = $team.id }
    return ($projects | Where-Object { $_.name -eq $Name } | Select-Object -First 1)
}

function Ensure-ProjectByName([string]$Name) {
    $existing = Get-ProjectByName $Name
    if ($existing) { return @($existing.id, $false) }
    $team = Get-DefaultTeam
    $p = Invoke-Penpot "create-project" @{ "team-id" = $team.id; name = $Name }
    return @($p.id, $true)
}

# Split a markdown doc into top-level sections (split on "## " headings;
# the preamble before the first heading rides with the doc title).
function Split-MarkdownSections([string]$Raw, [string]$FallbackTitle) {
    $sections = @()
    $lines = $Raw -split "`r?`n"
    $current = New-Object System.Collections.Generic.List[string]
    $title = $FallbackTitle
    foreach ($line in $lines) {
        if ($line -match '^## ') {
            $sections += ,@($title, ($current -join "`n"))
            $title = $line -replace '^## ', ''
            $current = New-Object System.Collections.Generic.List[string]
        } else {
            $current.Add($line)
        }
    }
    $sections += ,@($title, ($current -join "`n"))
    return $sections
}

switch ($Command.ToLower()) {

    "test" {
        Connect-Penpot
        $profile = Invoke-Penpot "get-profile"
        Write-Host "OK - authenticated as $($profile.fullname) <$($profile.email)>"
        $team = Get-DefaultTeam
        Write-Host "Team: $($team.name) ($($team.id))"
    }

    "ensure-project" {
        $name = $Args[0]
        if (-not $name) { Write-Error "Usage: ensure-project <name>"; exit 1 }
        Connect-Penpot
        $r = Ensure-ProjectByName $name
        if ($r[1]) { Write-Host "CREATED $name" } else { Write-Host "EXISTS $name" }
        Write-Host $r[0]
    }

    "url" {
        $name = $Args[0]
        Connect-Penpot
        $p = Get-ProjectByName $name
        if (-not $p) { Write-Error "No Penpot project named '$name'."; exit 1 }
        $team = Get-DefaultTeam
        Write-Host "$($env:PENPOT_URL)/#/dashboard/files?team-id=$($team.id)&project-id=$($p.id)"
    }

    "publish" {
        # publish <project> <file-title> <markdown-path>
        $projectName = $Args[0]
        $fileTitle   = $Args[1]
        $mdPath      = $Args[2]
        if (-not $projectName -or -not $fileTitle -or -not $mdPath) {
            Write-Error "Usage: publish <project> <file-title> <markdown-path>"; exit 1
        }
        if (-not (Test-Path $mdPath)) { Write-Error "No such file: $mdPath"; exit 1 }
        $raw = [IO.File]::ReadAllText($mdPath, [System.Text.Encoding]::UTF8)

        Connect-Penpot
        $pr = Ensure-ProjectByName $projectName
        $projectId = $pr[0]

        # Find or create the file.
        $files = Invoke-Penpot "get-project-files" @{ "project-id" = $projectId }
        $file = $files | Where-Object { $_.name -eq $fileTitle } | Select-Object -First 1
        if (-not $file) {
            $file = Invoke-Penpot "create-file" @{ "project-id" = $projectId; name = $fileTitle }
            Write-Host "file created: $fileTitle ($($file.id))"
        } else {
            Write-Host "file exists: $fileTitle ($($file.id))"
        }

        $detail = Invoke-Penpot "get-file" @{ id = $file.id }
        $revn = $detail.revn
        $pageId = $detail.data.pages[0]

        $sections = Split-MarkdownSections $raw $fileTitle
        $changes = New-Object System.Collections.Generic.List[object]

        # Remove previously published factory objects (marker prefix) so
        # re-publishing is idempotent and never duplicates boards.
        # NOTE: the API returns the key as camelCase 'pagesIndex'.
        if ($detail.data.pagesIndex) {
            $pageData = $detail.data.pagesIndex.$pageId
            if ($pageData -and $pageData.objects) {
                $pageData.objects.PSObject.Properties | ForEach-Object {
                    if ($_.Value.name -like "factory:*") {
                        $changes.Add(@{ type = "del-obj"; "page-id" = $pageId; id = $_.Name; "ignore-touched" = $true })
                    }
                }
            }
        }

        $root = "00000000-0000-0000-0000-000000000000"
        $ident = @{ a = 1; b = 0; c = 0; d = 1; e = 0; f = 0 }
        $y = 0.0
        foreach ($s in $sections) {
            $secTitle = $s[0]
            $secBody  = $s[1].Trim()
            if (-not $secBody -and $secTitle -eq $fileTitle) { continue }
            $objId = [guid]::NewGuid().ToString()
            $x = 0.0
            $width = 1100.0
            $lineCount = ([regex]::Matches($secBody, "`n").Count + 1)
            $height = [double][Math]::Max(80, 20 * ($lineCount + 3))
            $text = "== $secTitle ==`n`n$secBody"
            # Penpot shapes require full geometry (selrect/points/transform)
            # in addition to x/y/width/height - all derived from the box.
            $selrect = @{ x = $x; y = $y; width = $width; height = $height; x1 = $x; y1 = $y; x2 = ($x + $width); y2 = ($y + $height) }
            $points = @(
                @{ x = $x; y = $y }, @{ x = ($x + $width); y = $y },
                @{ x = ($x + $width); y = ($y + $height) }, @{ x = $x; y = ($y + $height) }
            )
            $obj = @{
                type = "add-obj"; id = $objId; "page-id" = $pageId
                "frame-id" = $root; "parent-id" = $root
                obj = @{
                    id = $objId; type = "text"; name = "factory: $secTitle"
                    x = $x; y = $y; width = $width; height = $height
                    "grow-type" = "auto-height"
                    selrect = $selrect; points = $points
                    transform = $ident; "transform-inverse" = $ident
                    "frame-id" = $root; "parent-id" = $root
                    content = @{
                        type = "root"
                        children = @(@{
                            type = "paragraph-set"
                            children = @(@{
                                type = "paragraph"
                                children = @(@{
                                    text = $text
                                    "font-family" = "sourcecodepro"
                                    "font-size" = "12"
                                    fills = @(@{ "fill-color" = "#000000"; "fill-opacity" = 1 })
                                })
                            })
                        })
                    }
                }
            }
            $changes.Add($obj)
            $y += $height + 40
        }

        $body = @{
            id = $file.id
            "session-id" = [guid]::NewGuid().ToString()
            revn = $revn
            vern = 0
            changes = $changes.ToArray()
        }
        Invoke-Penpot "update-file" $body | Out-Null
        Write-Host "OK - published $($sections.Count) section(s) of '$fileTitle' to Penpot project '$projectName'"
    }

    default {
        Write-Error "Unknown command '$Command'. Commands: test, ensure-project, publish, url. See README.md."
        exit 1
    }
}
