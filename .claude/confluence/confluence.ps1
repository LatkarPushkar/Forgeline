# ==============================================================================
# Factory Confluence Client - thin PowerShell wrapper over the Confluence Cloud
# REST API (/wiki/rest/api).
#
# Every factory Confluence operation goes through this one script so the
# orchestrator and agents never hand-roll HTTP calls and secrets never appear
# on a command line (tool inputs are logged to factory-audit.log).
#
# Usage:
#   ./confluence.ps1 <command> [args...]
#
# Commands:
#   test                                 Verify credentials + Confluence access
#   space-exists <key>                   Prints 'true' or 'false'
#   create-space <name> [key]            Create a space, prints its key
#   ensure-space <name> [key]            Create the space only if missing
#                                        (idempotent), prints its key
#   ensure-page <spaceKey> <title> <mdFile> [parentTitle]
#                                        Create OR update a page from a markdown
#                                        file (idempotent by title), prints URL
#   page-url <spaceKey> <title>          Print a page's web URL (or MISSING)
#   get-page <spaceKey> <title>          Print a page's current storage body
#                                        (to read human edits made in Confluence)
#
# Auth: uses CONFLUENCE_* env vars when set, otherwise falls back to the Jira
# credentials (same Atlassian site + API token work for Confluence):
#   $env:CONFLUENCE_SITE / JIRA_SITE          e.g. https://yourco.atlassian.net
#   $env:CONFLUENCE_EMAIL / JIRA_EMAIL
#   $env:CONFLUENCE_API_TOKEN / JIRA_API_TOKEN
#
# Per-project workspaces: the factory creates ONE SPACE per generated project
# (ensure-space), keyed identically to the project's Jira/Bitbucket key.
# ==============================================================================

param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Command,

    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$Args
)

$ErrorActionPreference = "Stop"

# --- Load local config: own first, then Jira's as credential fallback ---------
$localConfig = Join-Path $PSScriptRoot "config.local.ps1"
if (Test-Path $localConfig) { . $localConfig }
$jiraConfig = Join-Path (Split-Path $PSScriptRoot) "jira\config.local.ps1"
if (Test-Path $jiraConfig) { . $jiraConfig }

$Site  = if ($env:CONFLUENCE_SITE)      { $env:CONFLUENCE_SITE }      else { $env:JIRA_SITE }
$Email = if ($env:CONFLUENCE_EMAIL)     { $env:CONFLUENCE_EMAIL }     else { $env:JIRA_EMAIL }
$Token = if ($env:CONFLUENCE_API_TOKEN) { $env:CONFLUENCE_API_TOKEN } else { $env:JIRA_API_TOKEN }

function Assert-Env {
    if (-not $Site -or -not $Email -or -not $Token) {
        Write-Error "Missing Confluence credentials: set CONFLUENCE_SITE/EMAIL/API_TOKEN (or configure Jira - the same Atlassian token is reused). See .claude/confluence/README.md"
        exit 1
    }
}

function Get-AuthHeader {
    $b64 = [System.Convert]::ToBase64String([System.Text.Encoding]::ASCII.GetBytes("${Email}:${Token}"))
    return @{ Authorization = "Basic $b64"; "Content-Type" = "application/json"; Accept = "application/json" }
}

function Invoke-Confluence {
    param([string]$Method, [string]$Path, [object]$Body = $null, [switch]$AllowNotFound)
    Assert-Env
    $uri = "$($Site.TrimEnd('/'))/wiki$Path"
    try {
        if ($Body) {
            # PS 5.1 sends string bodies as Latin-1; Confluence requires UTF-8.
            # Encode explicitly so unicode in the docs survives.
            $json  = $Body | ConvertTo-Json -Depth 20
            $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
            $h = Get-AuthHeader
            $h["Content-Type"] = "application/json; charset=utf-8"
            return Invoke-RestMethod -Uri $uri -Method $Method -Headers $h -Body $bytes
        }
        return Invoke-RestMethod -Uri $uri -Method $Method -Headers (Get-AuthHeader)
    }
    catch {
        $resp = $_.Exception.Response
        $status = $null
        if ($resp) { try { $status = [int]$resp.StatusCode } catch {} }
        if ($AllowNotFound -and $status -eq 404) { return $null }
        $detail = ""
        if ($resp) {
            try {
                $reader = New-Object System.IO.StreamReader($resp.GetResponseStream())
                $detail = $reader.ReadToEnd()
            } catch {}
        }
        Write-Error "Confluence API $Method $Path failed: $($_.Exception.Message)`n$detail"
        exit 1
    }
}

function Test-SpaceExists([string]$Key) {
    $s = Invoke-Confluence -Method GET -Path "/rest/api/space/$Key" -AllowNotFound
    return ($null -ne $s)
}

function New-Space([string]$Name, [string]$Key) {
    $body = @{ key = $Key; name = $Name; description = @{ plain = @{ value = "Factory-generated documentation space for $Name"; representation = "plain" } } }
    Invoke-Confluence -Method POST -Path "/rest/api/space" -Body $body | Out-Null
}

# --- Minimal markdown -> Confluence storage-format (XHTML) conversion ---------
function Get-EscapedHtml([string]$s) {
    return $s.Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;")
}

function Get-InlineHtml([string]$s) {
    $s = Get-EscapedHtml $s
    $s = [regex]::Replace($s, '\*\*([^*]+)\*\*', '<strong>$1</strong>')
    $s = [regex]::Replace($s, '`([^`]+)`', '<code>$1</code>')
    return $s
}

# Converter state lives at script scope: PS nested/helper functions cannot
# mutate a parent function's locals, so Close-* helpers use $script:cv* vars.
function Close-CvPara {
    if ($script:cvPara.Count -gt 0) {
        [void]$script:cvOut.Append("<p>" + (($script:cvPara | ForEach-Object { Get-InlineHtml $_ }) -join "<br/>") + "</p>")
        $script:cvPara = @()
    }
}
function Close-CvList {
    if ($script:cvList) { [void]$script:cvOut.Append("</$($script:cvList)>"); $script:cvList = $null }
}
function Close-CvTable {
    if ($script:cvTable.Count -gt 0) {
        [void]$script:cvOut.Append("<table><tbody>")
        $first = $true
        foreach ($row in $script:cvTable) {
            $tag = if ($first) { "th" } else { "td" }
            [void]$script:cvOut.Append("<tr>")
            foreach ($cell in $row) { [void]$script:cvOut.Append("<$tag>" + (Get-InlineHtml $cell) + "</$tag>") }
            [void]$script:cvOut.Append("</tr>")
            $first = $false
        }
        [void]$script:cvOut.Append("</tbody></table>")
        $script:cvTable = @()
    }
}

# --- Mermaid -> SVG rendering ------------------------------------------------
# Bitbucket/Artifacts render ```mermaid natively; Confluence does not, so each
# mermaid block is pre-rendered to an SVG (mermaid-cli / mmdc) and attached to
# the page as an image. If mmdc is absent or a block fails, it falls back to the
# code macro (source text) - never blocks publishing.
function Get-MmdcPath {
    $p = Join-Path (Split-Path $PSScriptRoot) "mermaid\node_modules\.bin\mmdc.cmd"
    if (Test-Path $p) { return $p }
    return $null
}

function Get-DocSlug([string]$s) {
    $x = ($s.ToLower() -replace '[^a-z0-9]+', '-').Trim('-')
    if (-not $x) { $x = "diagram" }
    return $x
}

# Render every ```mermaid block to an SVG. Returns @{ Files=<ordered filenames,
# $null per failed/unrendered block>; Paths=@{filename=svgTempPath} }.
function Render-MermaidBlocks([string]$Markdown, [string]$Slug) {
    $result = @{ Files = @(); Paths = @{} }
    $blocks = @()
    $lines = $Markdown -split "`r?`n"
    $inM = $false; $buf = New-Object System.Text.StringBuilder
    foreach ($ln in $lines) {
        if ($inM) {
            if ($ln -match '^\s*```') { $blocks += $buf.ToString(); [void]$buf.Clear(); $inM = $false }
            else { [void]$buf.AppendLine($ln) }
        } elseif ($ln -match '^\s*```mermaid') { $inM = $true }
    }
    if ($blocks.Count -eq 0) { return $result }
    $mmdc = Get-MmdcPath
    if (-not $mmdc) { foreach ($b in $blocks) { $result.Files += $null }; return $result }
    $tmp = Join-Path $env:TEMP ("mmd-" + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tmp -Force | Out-Null
    for ($i = 0; $i -lt $blocks.Count; $i++) {
        $mmd = Join-Path $tmp "d$i.mmd"
        [System.IO.File]::WriteAllText($mmd, $blocks[$i], [System.Text.Encoding]::UTF8)
        $fn  = "mermaid-$Slug-$($i + 1).svg"
        $svg = Join-Path $tmp $fn
        $prev = $ErrorActionPreference; $ErrorActionPreference = "Continue"
        & $mmdc -i $mmd -o $svg -b white 2>&1 | Out-Null
        $ok = ($LASTEXITCODE -eq 0)
        $ErrorActionPreference = $prev
        if ($ok -and (Test-Path $svg)) { $result.Files += $fn; $result.Paths[$fn] = $svg }
        else { $result.Files += $null; Write-Host "  (mermaid block $($i + 1) did not render; kept as code)" }
    }
    return $result
}

# Create or update a page attachment via in-process multipart (no creds on any
# command line).
function Set-ConfluenceAttachment([string]$PageId, [string]$FilePath, [string]$FileName) {
    $b64 = [System.Convert]::ToBase64String([System.Text.Encoding]::ASCII.GetBytes("${Email}:${Token}"))
    $enc = [System.Text.Encoding]::UTF8
    $boundary = "----factory" + [Guid]::NewGuid().ToString('N')
    $LF = "`r`n"
    $ms = New-Object System.IO.MemoryStream
    $bw = New-Object System.IO.BinaryWriter($ms)
    $bw.Write($enc.GetBytes("--$boundary$LF" + "Content-Disposition: form-data; name=`"file`"; filename=`"$FileName`"$LF" + "Content-Type: image/svg+xml$LF$LF"))
    $bw.Write([System.IO.File]::ReadAllBytes($FilePath))
    $bw.Write($enc.GetBytes("$LF--$boundary--$LF"))
    $bw.Flush()
    $bytes = $ms.ToArray(); $bw.Close(); $ms.Close()
    $h = @{ Authorization = "Basic $b64"; "X-Atlassian-Token" = "no-check" }
    $ct = "multipart/form-data; boundary=$boundary"
    $base = "$($Site.TrimEnd('/'))/wiki/rest/api/content/$PageId/child/attachment"
    $encName = [System.Uri]::EscapeDataString($FileName)
    $ex = Invoke-Confluence -Method GET -Path "/rest/api/content/$PageId/child/attachment?filename=$encName" -AllowNotFound
    if ($ex -and $ex.results -and $ex.results.Count -gt 0) {
        Invoke-RestMethod -Uri "$base/$($ex.results[0].id)/data" -Method POST -Headers $h -ContentType $ct -Body $bytes | Out-Null
    } else {
        Invoke-RestMethod -Uri $base -Method POST -Headers $h -ContentType $ct -Body $bytes | Out-Null
    }
}

function ConvertTo-Storage([string]$Markdown, [string[]]$MermaidFiles = @()) {
    $script:cvMermaid    = @($MermaidFiles)
    $script:cvMermaidIdx = 0
    $script:cvOut   = New-Object System.Text.StringBuilder
    $script:cvPara  = @()
    $script:cvList  = $null   # 'ul' | 'ol' | $null
    $script:cvTable = @()
    $lines  = $Markdown -split "`r?`n"
    $inCode = $false
    $codeLang = ""
    $code   = New-Object System.Text.StringBuilder

    foreach ($line in $lines) {
        if ($inCode) {
            if ($line -match '^\s*```') {
                $emitted = $false
                if ($codeLang -eq 'mermaid') {
                    $fn = if ($script:cvMermaidIdx -lt $script:cvMermaid.Count) { $script:cvMermaid[$script:cvMermaidIdx] } else { $null }
                    $script:cvMermaidIdx++
                    if ($fn) {
                        [void]$script:cvOut.Append("<ac:image ac:align=`"center`"><ri:attachment ri:filename=`"$fn`"/></ac:image>")
                        $emitted = $true
                    }
                }
                if (-not $emitted) {
                    $cdata = $code.ToString().Replace("]]>", "]]]]><![CDATA[>")
                    [void]$script:cvOut.Append('<ac:structured-macro ac:name="code">')
                    if ($codeLang) { [void]$script:cvOut.Append("<ac:parameter ac:name=`"language`">$codeLang</ac:parameter>") }
                    [void]$script:cvOut.Append("<ac:plain-text-body><![CDATA[$cdata]]></ac:plain-text-body></ac:structured-macro>")
                }
                [void]$code.Clear()
                $inCode = $false
            } else {
                [void]$code.AppendLine($line)
            }
            continue
        }
        if ($line -match '^\s*```(\w*)') {
            Close-CvPara; Close-CvList; Close-CvTable
            $inCode = $true
            $codeLang = $Matches[1]
            continue
        }
        if ($line -match '^\s*\|(.+)\|\s*$') {
            Close-CvPara; Close-CvList
            $cells = $Matches[1] -split '\|' | ForEach-Object { $_.Trim() }
            $isSep = $true
            foreach ($c in $cells) { if ($c -notmatch '^:?-{2,}:?$') { $isSep = $false } }
            if (-not $isSep) { $script:cvTable += , $cells }
            continue
        }
        Close-CvTable
        if ($line -match '^(#{1,6})\s+(.*)$') {
            Close-CvPara; Close-CvList
            $level = $Matches[1].Length
            [void]$script:cvOut.Append("<h$level>" + (Get-InlineHtml $Matches[2]) + "</h$level>")
            continue
        }
        if ($line -match '^\s*[-*]\s+(.*)$') {
            Close-CvPara
            if ($script:cvList -ne 'ul') { Close-CvList; $script:cvList = 'ul'; [void]$script:cvOut.Append("<ul>") }
            [void]$script:cvOut.Append("<li>" + (Get-InlineHtml $Matches[1]) + "</li>")
            continue
        }
        if ($line -match '^\s*\d+\.\s+(.*)$') {
            Close-CvPara
            if ($script:cvList -ne 'ol') { Close-CvList; $script:cvList = 'ol'; [void]$script:cvOut.Append("<ol>") }
            [void]$script:cvOut.Append("<li>" + (Get-InlineHtml $Matches[1]) + "</li>")
            continue
        }
        if ($line -match '^\s*(---+|===+)\s*$') {
            Close-CvPara; Close-CvList
            [void]$script:cvOut.Append("<hr/>")
            continue
        }
        if ([string]::IsNullOrWhiteSpace($line)) {
            Close-CvPara; Close-CvList
            continue
        }
        $script:cvPara += $line
    }
    if ($inCode) {
        $cdata = $code.ToString().Replace("]]>", "]]]]><![CDATA[>")
        [void]$script:cvOut.Append("<ac:structured-macro ac:name=`"code`"><ac:plain-text-body><![CDATA[$cdata]]></ac:plain-text-body></ac:structured-macro>")
    }
    Close-CvPara; Close-CvList; Close-CvTable
    return $script:cvOut.ToString()
}

function Get-PageByTitle([string]$SpaceKey, [string]$Title) {
    $enc = [System.Uri]::EscapeDataString($Title)
    $r = Invoke-Confluence -Method GET -Path "/rest/api/content?spaceKey=$SpaceKey&title=$enc&expand=version" -AllowNotFound
    if ($r -and $r.results -and $r.results.Count -gt 0) { return $r.results[0] }
    return $null
}

function Get-PageUrl([string]$SpaceKey, [object]$Page) {
    return "$($Site.TrimEnd('/'))/wiki$($Page._links.webui)"
}

# ------------------------------------------------------------------------------
switch ($Command.ToLower()) {

    "test" {
        Assert-Env
        $r = Invoke-Confluence -Method GET -Path "/rest/api/space?limit=1"
        Write-Host "OK - Confluence reachable at $($Site.TrimEnd('/'))/wiki ($($r.size) space(s) visible)"
    }

    "space-exists" {
        if (Test-SpaceExists $Args[0].ToUpper()) { Write-Host "true" } else { Write-Host "false" }
    }

    "create-space" {
        $name = $Args[0]
        $key  = $Args[1].ToUpper()
        New-Space $name $key
        Write-Host $key
    }

    "ensure-space" {
        # Idempotent: safe to re-run on resume / later backlog additions. Prints the key either way.
        $name = $Args[0]
        if (-not $Args[1]) { Write-Error "Usage: confluence.ps1 ensure-space <name> <KEY>"; exit 1 }
        $key = $Args[1].ToUpper()
        if (Test-SpaceExists $key) {
            Write-Host "EXISTS $key"
        } else {
            New-Space $name $key
            Write-Host "CREATED $key"
        }
        Write-Host $key
    }

    "ensure-page" {
        # Create or update (by title) a page from a markdown file. Idempotent.
        $spaceKey = $Args[0].ToUpper()
        $title    = $Args[1]
        $mdFile   = $Args[2]
        $parent   = $Args[3]
        if (-not (Test-Path $mdFile)) { Write-Error "Markdown file not found: $mdFile"; exit 1 }
        $mdText  = [System.IO.File]::ReadAllText($mdFile, [System.Text.Encoding]::UTF8)
        # Pre-render mermaid blocks to SVG (attached below); code fallback if none.
        $mermaid = Render-MermaidBlocks $mdText (Get-DocSlug $title)
        $storage = ConvertTo-Storage $mdText $mermaid.Files
        $bodyObj = @{ storage = @{ value = $storage; representation = "storage" } }

        $ancestors = $null
        if ($parent) {
            $pp = Get-PageByTitle $spaceKey $parent
            if ($pp) { $ancestors = @(@{ id = $pp.id }) }
        }

        $existing = Get-PageByTitle $spaceKey $title
        if ($existing) {
            $body = @{
                id      = $existing.id
                type    = "page"
                title   = $title
                version = @{ number = ($existing.version.number + 1) }
                body    = $bodyObj
            }
            $r = Invoke-Confluence -Method PUT -Path "/rest/api/content/$($existing.id)" -Body $body
            $verb = "updated"
        } else {
            $body = @{
                type  = "page"
                title = $title
                space = @{ key = $spaceKey }
                body  = $bodyObj
            }
            if ($ancestors) { $body.ancestors = $ancestors }
            $r = Invoke-Confluence -Method POST -Path "/rest/api/content" -Body $body
            $verb = "created"
        }
        # Attach the rendered mermaid SVGs to the page (create-or-update by name).
        if ($mermaid.Paths.Count -gt 0) {
            foreach ($fn in @($mermaid.Paths.Keys)) { Set-ConfluenceAttachment $r.id $mermaid.Paths[$fn] $fn }
            Write-Host "  attached $($mermaid.Paths.Count) mermaid diagram image(s)"
        }
        Write-Host "${verb}: $(Get-PageUrl $spaceKey $r)"
    }

    "page-url" {
        $p = Get-PageByTitle $Args[0].ToUpper() $Args[1]
        if ($p) { Write-Host (Get-PageUrl $Args[0].ToUpper() $p) } else { Write-Host "MISSING" }
    }

    "get-page" {
        # Fetch a page's CURRENT storage body so the orchestrator can read edits a
        # human made in Confluence (the review-in-Confluence checkpoint flow).
        # Prints a header (title/version/id/url) then the raw storage XHTML body.
        $spaceKey = $Args[0].ToUpper()
        $title    = $Args[1]
        $enc = [System.Uri]::EscapeDataString($title)
        $r = Invoke-Confluence -Method GET -Path "/rest/api/content?spaceKey=$spaceKey&title=$enc&expand=body.storage,version" -AllowNotFound
        if (-not ($r -and $r.results -and $r.results.Count -gt 0)) { Write-Host "MISSING"; exit 0 }
        $p = $r.results[0]
        Write-Host "PAGE: $title  (version $($p.version.number), id $($p.id))"
        Write-Host "URL: $(Get-PageUrl $spaceKey $p)"
        Write-Host "----- STORAGE BODY -----"
        Write-Output $p.body.storage.value
    }

    default {
        Write-Error "Unknown command: $Command. Run with 'test' or see .claude/confluence/README.md for the command list."
        exit 1
    }
}
