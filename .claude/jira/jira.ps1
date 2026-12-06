# ==============================================================================
# Factory Jira Client - thin PowerShell wrapper over the Jira Cloud REST API v3
# (and the Agile API v1.0 for the Kanban board).
#
# Every factory Jira operation goes through this one script so the orchestrator
# and agents never hand-roll HTTP calls. Secrets are read from env vars only.
#
# NO SPRINTS: the factory runs a continuous Kanban backlog. There is no sprint
# object anywhere - stories/tasks/bugs are created directly into the project
# and flow across the board (To Do -> ... -> Done) whenever they are ready,
# ordered by priority (P0/P1/P2) and file-ownership readiness, never batched
# into a sprint. See docs/factory-overview.md section 4 (delivery mechanism).
#
# Usage:
#   ./jira.ps1 <command> [args...]
#
# Commands:
#   test                                   Verify credentials (GET /myself)
#   project-exists <key>                   Print EXISTS or MISSING for a project key
#   create-project <name> [key]            Create a company-managed Kanban project, prints its key
#                                          (JIRA_PROJECT_STYLE=team for legacy team-managed)
#   ensure-project <name> [key]            Create the project only if missing (idempotent), prints its key
#   create-epic  <summary> [description]   Create an Epic, prints its key
#   create-story <summary> [description] [epicKey]
#                                          Create a Story (optionally under epic)
#   create-task  <summary> [description] [parentStoryKey]
#                                          Create a Sub-task under a Story
#   create-bug   <summary> [description] [epicKey]
#                                          Create a Bug (used for security findings)
#   transition   <issueKey> <statusName>   Move an issue to a workflow status
#   transitions  <issueKey>                List the moves Jira allows from the issue's current
#                                          status: "<id>|<transition name>|<target status>" (read-only)
#   history      <issueKey>                An issue's status changes and comments, oldest first:
#                                          "STATUS|<time>|<from>|<to>" and "COMMENT|<time>|<text>"
#                                          (read-only; docs/decisions/0007-review-and-rework-visibility.md)
#   comment      <issueKey> <text>         Add a comment to an issue
#   link-refs    <keys|jql> "Label=url"..  Write/refresh the "Reference Links" block
#                                          on issue descriptions (Jira = the nav hub)
#   board                                  Print the Kanban board id for the project
#   board-url                              Print the board's real URL (the only source for jira_board_url)
#   info <issueKey>                        Print summary + status of an issue
#
# Auth (set these in your shell or in config.local.ps1 - see README.md):
#   $env:JIRA_SITE         e.g. https://yourcompany.atlassian.net
#   $env:JIRA_EMAIL        the Atlassian account email
#   $env:JIRA_API_TOKEN    an API token from id.atlassian.com
#   $env:JIRA_PROJECT_KEY  fallback project key when no -Project is given
#
# Per-project workspaces: every command that touches issues/boards accepts
#   -Project <KEY>
# which overrides JIRA_PROJECT_KEY for that call. The factory creates one Jira
# project per generated project (ensure-project) and passes -Project everywhere.
#
# Agent attribution: every command that writes accepts
#   -Agent <agent-name>
# so the board tracks WHO (which factory agent) did what:
#   create-*   -> label "factory-agent-<name>" + "Created by factory agent" line
#   transition -> follow-up comment "Status -> X - by factory agent: <name>"
#   comment    -> text prefixed "[factory agent: <name>]"
# ==============================================================================

param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Command,

    [string]$Project,

    [string]$Agent,

    # Requirement id(s) for traceability, e.g. "FR-1.1,FR-1.2" -> "FR-1.1" labels
    # on the created story/bug, so Jira is queryable by requirement (RTM).
    [string]$Fr,

    # Orthogonal Defect Classification for bugs, e.g.
    #   "activity=qa;trigger=coverage;type=algorithm;qualifier=incorrect;impact=usability"
    # -> odc-* labels + an ODC block in the description.
    [string]$Odc,

    # Ballpark implementation size for token estimation: S | M | L | XL.
    # -> "size-<x>" label + an "Est. tokens" description line (+ best-effort
    # Story Points). Bands are empirical (calibrated from agent_run actuals).
    [string]$Size,

    # Epic key for an EPIC-LEVEL (integration/cross-story) bug: sets the bug's
    # parent to the epic (team-managed Jira allows Bug->Epic). Story-level bugs
    # keep the positional story key as a Relates link instead.
    [string]$Epic,

    # Cross-platform reference links, so JIRA IS THE SINGLE NAVIGATION HUB: from
    # any issue a human reaches the Confluence pages, the UX visual prototype,
    # the Penpot canvas, the repo and the dashboards. Format:
    #   -Refs "Requirements=https://...;Visual Prototype=https://..."
    # (link-refs also takes each "Label=url" as its own positional arg, for URLs
    # that contain a semicolon). -> a sentinel-delimited "Reference Links" block
    # in the description, which link-refs replaces in place as later pipeline
    # phases publish more documents.
    [string]$Refs,

    # Work source: AI | Manual. The DEVELOPER AGENT only picks up AI-generated
    # work, so this is the gate that keeps it off human-owned manual tasks.
    # -> label factory-ai-generated | factory-manual (the reliable gate) AND the
    # "Source" custom field when JIRA_FIELD_SOURCE is configured. Default = AI.
    [string]$Source,

    # Default @() (not $null) so a command called with no trailing arguments hits
    # its own "Usage: ..." guard instead of "Cannot index into a null array".
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$Args = @()
)

$ErrorActionPreference = "Stop"

# --- Load optional local config (gitignored) so env vars can be set once -------
$localConfig = Join-Path $PSScriptRoot "config.local.ps1"
if (Test-Path $localConfig) { . $localConfig }

# --- Validate credentials -----------------------------------------------------
function Assert-Env {
    $missing = @()
    foreach ($v in @("JIRA_SITE", "JIRA_EMAIL", "JIRA_API_TOKEN", "JIRA_PROJECT_KEY")) {
        if (-not (Get-Item "env:$v" -ErrorAction SilentlyContinue)) { $missing += $v }
    }
    if ($missing.Count -gt 0) {
        Write-Error "Missing required env vars: $($missing -join ', '). See .claude/jira/README.md"
        exit 1
    }
}

$Site       = if ($env:JIRA_SITE) { $env:JIRA_SITE.TrimEnd("/") } else { $null }
# Effective project: -Project argument > JIRA_PROJECT env override > configured default
$ProjectKey = if ($Project) { $Project } elseif ($env:JIRA_PROJECT) { $env:JIRA_PROJECT } else { $env:JIRA_PROJECT_KEY }

function Get-AuthHeader {
    $pair  = "$($env:JIRA_EMAIL):$($env:JIRA_API_TOKEN)"
    $bytes = [System.Text.Encoding]::ASCII.GetBytes($pair)
    $b64   = [System.Convert]::ToBase64String($bytes)
    return @{ Authorization = "Basic $b64"; "Content-Type" = "application/json"; Accept = "application/json" }
}

# Split ONE line into ADF inline nodes, turning URLs into REAL clickable links -
# what makes Jira usable as the single navigation hub (a bare URL sitting in an
# ADF text node is plain text, not a hyperlink). Handles http(s) URLs and
# markdown-style [label](url).
function ConvertTo-AdfInline([string]$line) {
    if ([string]::IsNullOrEmpty($line)) { return @() }
    $rx    = [regex]'\[([^\]]+)\]\((https?://[^\s)]+)\)|(https?://[^\s<>"'']+)'
    $nodes = @()
    $pos   = 0
    foreach ($m in $rx.Matches($line)) {
        if ($m.Index -gt $pos) { $nodes += @{ type = "text"; text = $line.Substring($pos, $m.Index - $pos) } }
        $trail = ""
        if ($m.Groups[1].Success) {
            $label = $m.Groups[1].Value
            $href  = $m.Groups[2].Value
        } else {
            $href = $m.Groups[3].Value
            # Trailing punctuation belongs to the sentence, not to the URL.
            while ($href.Length -gt 1 -and ".,;:!?".Contains($href.Substring($href.Length - 1))) {
                $trail = $href.Substring($href.Length - 1) + $trail
                $href  = $href.Substring(0, $href.Length - 1)
            }
            $label = $href
        }
        $nodes += @{ type = "text"; text = $label; marks = @(@{ type = "link"; attrs = @{ href = $href } }) }
        if ($trail) { $nodes += @{ type = "text"; text = $trail } }
        $pos = $m.Index + $m.Length
    }
    if ($pos -lt $line.Length) { $nodes += @{ type = "text"; text = $line.Substring($pos) } }
    return @($nodes)
}

# Wrap plain text into a minimal Atlassian Document Format (ADF) node.
function ConvertTo-Adf([string]$text) {
    if ([string]::IsNullOrWhiteSpace($text)) { $text = " " }
    $paragraphs = @()
    foreach ($line in ($text -split "`n")) {
        $inline = @(ConvertTo-AdfInline ($line -replace "`r", ""))
        # A blank line becomes an EMPTY paragraph (an empty text node is invalid
        # ADF) - same visual spacing, valid document.
        if ($inline.Count -eq 0) { $paragraphs += @{ type = "paragraph" } }
        else { $paragraphs += @{ type = "paragraph"; content = $inline } }
    }
    return @{ type = "doc"; version = 1; content = $paragraphs }
}

function Invoke-Jira {
    param(
        [string]$Method,
        [string]$Path,          # path after the site root, e.g. /rest/api/3/issue
        [object]$Body = $null
    )
    Assert-Env
    $uri     = "$Site$Path"
    $headers = Get-AuthHeader
    try {
        if ($Body) {
            $json = $Body | ConvertTo-Json -Depth 30
            return Invoke-RestMethod -Uri $uri -Method $Method -Headers $headers -Body $json
        }
        else {
            return Invoke-RestMethod -Uri $uri -Method $Method -Headers $headers
        }
    }
    catch {
        $resp = $_.Exception.Response
        $detail = ""
        if ($resp) {
            try {
                $reader = New-Object System.IO.StreamReader($resp.GetResponseStream())
                $detail = $reader.ReadToEnd()
            } catch {}
        }
        Write-Error "Jira API $Method $Path failed: $($_.Exception.Message)`n$detail"
        exit 1
    }
}

# Like Invoke-Jira but returns $null on failure instead of exiting - for
# best-effort calls that have a fallback (e.g. create-bug's priority attempt).
function Invoke-JiraSafe {
    param([string]$Method, [string]$Path, [object]$Body = $null)
    Assert-Env
    $uri     = "$Site$Path"
    $headers = Get-AuthHeader
    try {
        if ($Body) {
            $json = $Body | ConvertTo-Json -Depth 30
            return Invoke-RestMethod -Uri $uri -Method $Method -Headers $headers -Body $json
        } else {
            return Invoke-RestMethod -Uri $uri -Method $Method -Headers $headers
        }
    } catch {
        return $null
    }
}

# Like Invoke-JiraSafe but returns $true/$false - for calls whose success is a
# 204 No Content (e.g. PUT /issue), where a $null result can't be told apart
# from a failure.
function Invoke-JiraTry {
    param([string]$Method, [string]$Path, [object]$Body = $null)
    Assert-Env
    try {
        if ($Body) {
            $json = $Body | ConvertTo-Json -Depth 30
            Invoke-RestMethod -Uri "$Site$Path" -Method $Method -Headers (Get-AuthHeader) -Body $json | Out-Null
        } else {
            Invoke-RestMethod -Uri "$Site$Path" -Method $Method -Headers (Get-AuthHeader) | Out-Null
        }
        return $true
    } catch {
        return $false
    }
}

# Returns $true/$false without exiting - used by project-exists / ensure-project.
# Jira's search (GET /rest/api/3/search/jql) returns at most 100 issues per call and hands out the
# rest through nextPageToken until isLast. Read page after page, up to $Max issues, so a search never
# silently stops at the first 100 (docs/decisions/0006-jira-search-pagination.md). When $Max cuts the
# result short, $script:SearchTruncated is set and the caller prints a WARNING line.
$script:SearchTruncated = $false
function Search-Jql([string]$Jql, [string]$Fields, [int]$Max = 5000) {
    $script:SearchTruncated = $false
    $enc    = [System.Uri]::EscapeDataString($Jql)
    $issues = New-Object System.Collections.ArrayList
    $token  = $null
    for ($page = 0; $page -lt 100; $page++) {
        $size = [Math]::Min(100, $Max - $issues.Count)
        $path = "/rest/api/3/search/jql?jql=$enc&maxResults=$size&fields=$Fields"
        if ($token) { $path += "&nextPageToken=" + [System.Uri]::EscapeDataString($token) }
        $r = Invoke-Jira -Method GET -Path $path
        foreach ($i in @($r.issues)) { [void]$issues.Add($i) }
        $token = $r.nextPageToken
        if ($r.isLast -or -not $token -or @($r.issues).Count -eq 0) { return ,$issues.ToArray() }
        if ($issues.Count -ge $Max) { $script:SearchTruncated = $true; return ,$issues.ToArray() }
    }
    # 100 pages without an end: stop rather than loop on a token that never runs out.
    $script:SearchTruncated = $true
    return ,$issues.ToArray()
}

function Test-JiraProjectExists([string]$Key) {
    Assert-Env
    try {
        $null = Invoke-RestMethod -Uri "$Site/rest/api/3/project/$Key" -Method GET -Headers (Get-AuthHeader)
        return $true
    } catch { return $false }
}

# Derive a project key from a name: initials of the words, A-Z only, 2-10 chars.
# "editorial-cms" -> "EC"; single word takes its first 4 letters.
function New-JiraProjectKey([string]$Name) {
    $words = ($Name -split "[^A-Za-z0-9]+") | Where-Object { $_ }
    if ($words.Count -ge 2) { $key = ($words | ForEach-Object { $_.Substring(0,1) }) -join "" }
    else { $key = $words[0].Substring(0, [Math]::Min(4, $words[0].Length)) }
    $key = ($key.ToUpper() -replace "[^A-Z0-9]", "")
    if ($key -notmatch "^[A-Z]") { $key = "P$key" }
    if ($key.Length -lt 2) { $key = ($key + "PR").Substring(0,2) }
    if ($key.Length -gt 10) { $key = $key.Substring(0,10) }
    return $key
}

# The shared site-level workflow/scheme names (created once by ensure-workflow).
$FactoryWorkflowName = "Software Factory Workflow"
$FactorySchemeName   = "Software Factory Scheme"

function Get-FactoryScheme {
    $startAt = 0
    do {
        $page = Invoke-JiraSafe -Method GET -Path "/rest/api/3/workflowscheme?startAt=$startAt&maxResults=50"
        if (-not $page) { return $null }
        $hit = @($page.values | Where-Object { $_.name -eq $FactorySchemeName }) | Select-Object -First 1
        if ($hit) { return $hit }
        $startAt += 50
    } while (-not $page.isLast)
    return $null
}

# Find a GLOBAL-scope status by exact name; returns the status object or $null.
function Get-GlobalStatus([string]$Name) {
    $enc = [System.Uri]::EscapeDataString($Name)
    $r = Invoke-JiraSafe -Method GET -Path "/rest/api/3/statuses/search?searchString=$enc&maxResults=200"
    if (-not $r -or -not $r.values) { return $null }
    return @($r.values | Where-Object { $_.name -eq $Name -and (-not $_.scope -or $_.scope.type -eq "GLOBAL") }) | Select-Object -First 1
}

# Create a Kanban project; its board is auto-created with a continuous backlog
# (no sprint object - the factory pulls work by priority/readiness, not by
# batch). Default style is COMPANY-MANAGED so every project shares the ONE
# saved site-level "Software Factory Workflow" (created once by
# ensure-workflow) instead of per-project team-managed columns. Set
# JIRA_PROJECT_STYLE=team for the old next-gen behavior. Requires
# Create-Projects permission (site admin).
function New-JiraProject([string]$Name, [string]$Key) {
    $me = Invoke-Jira -Method GET -Path "/rest/api/3/myself"
    $style = if ($env:JIRA_PROJECT_STYLE) { $env:JIRA_PROJECT_STYLE.ToLower() } else { "company" }
    $template = if ($style -eq "team") { "com.pyxis.greenhopper.jira:gh-simplified-agility-kanban" }
                else { "com.pyxis.greenhopper.jira:gh-kanban-template" }
    $body = @{
        key                = $Key
        name               = $Name
        projectTypeKey     = "software"
        projectTemplateKey = $template
        leadAccountId      = $me.accountId
        assigneeType       = "PROJECT_LEAD"
    }
    $created = Invoke-Jira -Method POST -Path "/rest/api/3/project" -Body $body
    if ($style -ne "team") {
        # Attach the shared factory workflow scheme (best-effort; the project is
        # empty so the assignment applies without an issue-migration wizard).
        $scheme = Get-FactoryScheme
        if ($scheme) {
            $r = Invoke-JiraSafe -Method PUT -Path "/rest/api/3/workflowscheme/project" -Body @{ workflowSchemeId = "$($scheme.id)"; projectId = "$($created.id)" }
            if ($null -ne $r -or $?) { Write-Host "  workflow scheme '$($scheme.name)' assigned" }
        } else {
            Write-Host "  NOTE: 'Software Factory Scheme' not found - run 'jira.ps1 ensure-workflow' once, then re-run ensure-project (or assign the scheme in Project settings > Workflows)."
        }
    }
    return $Key
}

$AgentName = if ($Agent) { $Agent.ToLower() } else { $null }

# --- Requirement (FR) + ODC label helpers (for the RTM) -----------------------
# FR ids -> "FR-1.1" style labels (Jira labels can't contain spaces; dots ok).
function Get-FrLabels([string]$FrSpec) {
    if (-not $FrSpec) { return @() }
    return @($FrSpec -split "[,; ]+" | Where-Object { $_ } | ForEach-Object { ($_ -replace '\s','').ToUpper() })
}

# Orthogonal Defect Classification. Accepts "activity=qa;trigger=coverage;..."
# Two simple-return helpers (array / string) - a hashtable return misbehaved
# inside this script's switch scope, arrays like Get-FrLabels are reliable.
$OdcAttrList = @("activity", "trigger", "type", "qualifier", "impact")
function Get-OdcPairs([string]$OdcSpec) {
    $pairs = @()
    if ($OdcSpec) {
        foreach ($pair in ($OdcSpec -split ";")) {
            $eq = $pair.IndexOf("=")
            if ($eq -lt 1) { continue }
            $k = $pair.Substring(0, $eq).Trim().ToLower()
            $v = ($pair.Substring($eq + 1).Trim().ToLower() -replace '[^a-z0-9-]', '-')
            if (($OdcAttrList -contains $k) -and $v) { $pairs += "$k=$v" }
        }
    }
    return @($pairs)
}
function Get-OdcLabels([string]$OdcSpec) {
    return @(Get-OdcPairs $OdcSpec | ForEach-Object { "odc-" + ($_ -replace "=", "-") })
}
function Get-OdcBlock([string]$OdcSpec) {
    $pairs = @(Get-OdcPairs $OdcSpec)
    if ($pairs.Count -eq 0) { return "" }
    $lines = $pairs | ForEach-Object { $kv = $_ -split "="; ("  {0,-10}: {1}" -f $kv[0], $kv[1]) }
    return "ODC Classification (Orthogonal Defect Classification):`n" + ($lines -join "`n")
}

# Token estimation bands (whole-story cost through dev -> review -> qa,
# calibrated from agent_run actuals; a rough planning aid, not a commitment).
# Recalibrated at the retrospective from estimate-vs-actual variance.
$SizeTokens = @{ "s" = 350000; "m" = 600000; "l" = 900000; "xl" = 1400000 }
function Get-SizeInfo([string]$SizeSpec) {
    # returns @(label, estTokens, points) or @($null,0,0) when unset/invalid
    if (-not $SizeSpec) { return @($null, 0, 0) }
    $s = $SizeSpec.Trim().ToLower()
    if (-not $SizeTokens.ContainsKey($s)) { return @($null, 0, 0) }
    $tok = $SizeTokens[$s]
    $pts = [int][Math]::Round($tok / 100000.0)   # ~1 point per 100k tokens
    return @("size-$s", $tok, $pts)
}

# --- Cross-platform reference links (JIRA IS THE SINGLE NAVIGATION HUB) --------
# Every factory-created issue carries a "Reference Links" block: the Confluence
# pages, the UX visual prototype, the Penpot canvas, the repo, the dashboards -
# so a human working the board never has to go hunting across five platforms.
# The block is sentinel-delimited so `link-refs` can REPLACE it in place as later
# pipeline phases publish more documents, without disturbing anything else in the
# description - including edits a human made in Jira.
$RefsBegin = "--- Reference Links (auto-maintained by the factory) ---"
$RefsEnd   = "--- end Reference Links ---"

# "Label=url" items, either as separate args or ";"-joined in one -Refs string.
function Get-RefPairs([string[]]$Specs) {
    $pairs = @()
    foreach ($spec in @($Specs)) {
        if (-not $spec) { continue }
        foreach ($item in ($spec -split ";")) {
            $t = $item.Trim()
            if (-not $t) { continue }
            $i = $t.IndexOf("=")
            if ($i -lt 1) { continue }
            $label = $t.Substring(0, $i).Trim()
            $url   = $t.Substring($i + 1).Trim()
            # An unpublished page prints MISSING (confluence.ps1 page-url) - skip
            # it rather than ship a dead link; a later refresh fills it in.
            if (-not $label -or -not $url -or $url -eq "MISSING" -or $url -eq "-") { continue }
            $pairs += @{ label = $label; url = $url }
        }
    }
    return @($pairs)
}

function Get-RefsBlock([string[]]$Specs) {
    # @() because PowerShell unrolls a 1-element array out of a function, and a
    # bare hashtable's .Count is its key count, not 1.
    $pairs = @(Get-RefPairs $Specs)
    if ($pairs.Count -eq 0) { return "" }
    $lines = @($RefsBegin)
    foreach ($p in $pairs) { $lines += "$($p.label): $($p.url)" }
    $lines += $RefsEnd
    return ($lines -join "`n")
}

# Flatten an ADF node to plain text - used to find the sentinel paragraphs.
function Get-AdfText($node) {
    if ($null -eq $node) { return "" }
    $s = ""
    if ($node.type -eq "text" -and $node.text) { $s += [string]$node.text }
    if ($node.content) { foreach ($c in @($node.content)) { $s += (Get-AdfText $c) } }
    return $s
}

# Replace (or append) the Reference Links block inside an existing ADF doc.
# SURGICAL: only the sentinel-delimited nodes are swapped, so the rest of the
# description - including a human's own formatting - survives untouched.
function Set-AdfRefs($doc, [string]$BlockText) {
    $blockNodes = @((ConvertTo-Adf $BlockText).content)
    $content    = @()
    if ($doc -and $doc.content) { $content = @($doc.content) }
    $begin = -1; $end = -1
    for ($i = 0; $i -lt $content.Count; $i++) {
        $t = (Get-AdfText $content[$i]).Trim()
        if ($begin -lt 0) { if ($t -eq $RefsBegin) { $begin = $i } }
        elseif ($t -eq $RefsEnd) { $end = $i; break }
    }
    if ($begin -ge 0) {
        # A begin sentinel with no end (hand-edited) replaces to the end of the doc.
        $last = if ($end -ge $begin) { $end } else { $content.Count - 1 }
        $head = if ($begin -gt 0) { @($content[0..($begin - 1)]) } else { @() }
        $tail = if ($last -lt ($content.Count - 1)) { @($content[($last + 1)..($content.Count - 1)]) } else { @() }
        $new  = @($head) + $blockNodes + @($tail)
    } elseif ($content.Count -gt 0) {
        # No block yet (issue predates the links, or was created without -Refs):
        # append, but keep the agent byline last so a backfilled description has
        # the same shape as a freshly created one.
        $at = $content.Count
        for ($i = $content.Count - 1; $i -ge 0; $i--) {
            $t = (Get-AdfText $content[$i]).Trim()
            if (-not $t) { continue }
            if ($t -like "Created by factory agent:*") { $at = $i }
            break
        }
        $head = if ($at -gt 0) { @($content[0..($at - 1)]) } else { @() }
        $tail = if ($at -lt $content.Count) { @($content[$at..($content.Count - 1)]) } else { @() }
        $new  = @($head) + $blockNodes + @($tail)
    } else {
        $new = @($blockNodes)
    }
    return @{ type = "doc"; version = 1; content = @($new) }
}

function New-Issue {
    param(
        [string]$IssueType,     # Epic | Story | Task | Sub-task
        [string]$Summary,
        [string]$Description,
        [string]$ParentKey = $null,
        [string[]]$ExtraLabels = @(),
        [string]$SizeSpec = $null
    )
    $si = Get-SizeInfo $SizeSpec
    if ($si[0]) { $Description = "$Description`n`nEst. tokens: ~$([int]($si[1]/1000))k ($($SizeSpec.ToUpper())) - ballpark planning estimate" }
    # Reference links go ABOVE the byline so the navigation block sits directly
    # under the story text where a human looks for it.
    $refsBlock = Get-RefsBlock $Refs
    if ($refsBlock) { $Description = "$Description`n`n$refsBlock" }
    if ($AgentName) {
        $Description = "$Description`n`nCreated by factory agent: $AgentName"
    }
    $labels = @()
    if ($AgentName) { $labels += "factory-agent-$AgentName" }
    $labels += $ExtraLabels
    if ($si[0]) { $labels += $si[0] }
    # Work-source gate (Story/Task/Sub-task/Bug - not Epics): the developer agent
    # only works "factory-ai-generated" items, so human-added "factory-manual"
    # tasks are left alone. Default = AI-generated (the factory creates AI work).
    $srcValue = $null
    if ($IssueType -ne "Epic") {
        # $srcValue must match the Source field's OPTION LABELS exactly
        # ('AI generated' / 'Manual' - user-created multicheckbox on ECMS).
        if ($Source -and $Source.Trim().ToLower() -eq "manual") { $labels += "factory-manual"; $srcValue = "Manual" }
        else { $labels += "factory-ai-generated"; $srcValue = "AI generated" }
    }
    $fields = @{
        project     = @{ key = $ProjectKey }
        summary     = $Summary
        description = (ConvertTo-Adf $Description)
        issuetype   = @{ name = $IssueType }
    }
    if ($labels.Count -gt 0) { $fields.labels = @($labels | Select-Object -Unique) }
    if ($ParentKey) { $fields.parent = @{ key = $ParentKey } }
    # Best-effort custom fields (hybrid model): the labels above are the reliable
    # source of truth; these named fields are display polish and only populate
    # when their ids are configured (set once in config.local.ps1 after wiring
    # the field onto the team-managed project's screens - see `ensure-field`).
    # All go on a "with-extras" attempt that falls back to the base create if any
    # field is rejected by the create screen (team-managed screens are strict).
    $extras = @{}
    if ($si[0] -and $si[2] -gt 0 -and $env:JIRA_STORYPOINTS_FIELD) { $extras[$env:JIRA_STORYPOINTS_FIELD] = $si[2] }
    if ($si[1] -and $env:JIRA_FIELD_EXPTOKEN) { $extras[$env:JIRA_FIELD_EXPTOKEN] = $si[1] }          # Expected Tokens (number)
    if ($Fr -and $env:JIRA_FIELD_RTM) { $extras[$env:JIRA_FIELD_RTM] = $Fr }                            # RTM Tag (text)
    # Source is a multicheckbox (array of options) - send [{value: ...}], not a string.
    if ($srcValue -and $env:JIRA_FIELD_SOURCE) { $extras[$env:JIRA_FIELD_SOURCE] = @(@{ value = $srcValue }) }
    if ($extras.Count -gt 0) {
        $withExtras = $fields.Clone()
        foreach ($k in $extras.Keys) { $withExtras[$k] = $extras[$k] }
        $r = Invoke-JiraSafe -Method POST -Path "/rest/api/3/issue" -Body @{ fields = $withExtras }
        if ($r) { return $r.key }
    }
    $result = Invoke-Jira -Method POST -Path "/rest/api/3/issue" -Body @{ fields = $fields }
    return $result.key
}

# ------------------------------------------------------------------------------
switch ($Command.ToLower()) {

    "test" {
        $me = Invoke-Jira -Method GET -Path "/rest/api/3/myself"
        Write-Host "OK - authenticated as $($me.displayName) <$($me.emailAddress)>"
        Write-Host "Site: $Site  Default project: $ProjectKey (factory runs create one project per generated project)"
    }

    "project-exists" {
        if (Test-JiraProjectExists $Args[0]) { Write-Host "EXISTS" } else { Write-Host "MISSING" }
    }

    "create-project" {
        $name = $Args[0]
        $key  = if ($Args[1]) { $Args[1].ToUpper() } else { New-JiraProjectKey $name }
        Write-Host (New-JiraProject $name $key)
    }

    "ensure-project" {
        # Idempotent: safe to re-run on resume. Prints the key either way.
        $name = $Args[0]
        $key  = if ($Args[1]) { $Args[1].ToUpper() } else { New-JiraProjectKey $name }
        if (Test-JiraProjectExists $key) {
            Write-Host "EXISTS $key"
        } else {
            $null = New-JiraProject $name $key
            Write-Host "CREATED $key"
        }
        Write-Host $key
    }

    "create-epic" {
        $key = New-Issue -IssueType "Epic" -Summary $Args[0] -Description $Args[1] -SizeSpec $Size
        Write-Host $key
    }

    "create-story" {
        # -Fr "FR-1.1,FR-1.2" labels the story with its requirement ids (RTM).
        # -Size S|M|L|XL adds a token estimate (label + description + points).
        $frLabels = Get-FrLabels $Fr
        $key = New-Issue -IssueType "Story" -Summary $Args[0] -Description $Args[1] -ParentKey $Args[2] -ExtraLabels $frLabels -SizeSpec $Size
        Write-Host $key
    }

    "create-task" {
        # Standalone TASK (sibling of Story under an Epic) for non-user-facing
        # work - infra, chores, spikes. Parent = the Epic. Its own Sub-tasks are
        # added with create-subtask <...> <TASK-KEY>. (For the implementation
        # breakdown of a Story, use create-subtask, not this.)
        $key = New-Issue -IssueType "Task" -Summary $Args[0] -Description $Args[1] -ParentKey $Args[2] -ExtraLabels (Get-FrLabels $Fr) -SizeSpec $Size
        Write-Host $key
    }

    "create-subtask" {
        # Sub-task under a Story or a Task. Some sites name the type "Sub-task",
        # others "Subtask" (set JIRA_SUBTASK_TYPE). This is the Story
        # implementation breakdown (spec-writer, Phase 3.5).
        $type = if ($env:JIRA_SUBTASK_TYPE) { $env:JIRA_SUBTASK_TYPE } else { "Sub-task" }
        $key  = New-Issue -IssueType $type -Summary $Args[0] -Description $Args[1] -ParentKey $Args[2] -SizeSpec $Size
        Write-Host $key
    }

    "size" {
        # Retro-apply a size estimate to an existing issue: size <KEY> -Size M
        $key = $Args[0]
        $si = Get-SizeInfo $Size
        if (-not $key -or -not $si[0]) { Write-Error "Usage: size <KEY> -Size S|M|L|XL"; exit 1 }
        $existing = Invoke-Jira -Method GET -Path "/rest/api/3/issue/$($key)?fields=labels"
        $kept = @(@($existing.fields.labels) | Where-Object { $_ -notmatch '^size-' })
        Invoke-Jira -Method PUT -Path "/rest/api/3/issue/$key" -Body @{ fields = @{ labels = @($kept + $si[0] | Select-Object -Unique) } } | Out-Null
        # Best-effort: also stamp the Expected Tokens card field when configured
        # (separate PUT so a screen without the field never breaks the sizing).
        if ($env:JIRA_FIELD_EXPTOKEN) {
            Invoke-JiraSafe -Method PUT -Path "/rest/api/3/issue/$key" -Body @{ fields = @{ $env:JIRA_FIELD_EXPTOKEN = $si[1] } } | Out-Null
        }
        Write-Host "OK - $key sized $($Size.ToUpper()) (~$([int]($si[1]/1000))k tokens)"
    }

    "estimate" {
        # Roll up token estimates from size-* labels: estimate [jql]
        # Prints total + by-size breakdown; the orchestrator pushes this to
        # Grafana for the burnup/burndown chart.
        $jql = if ($Args[0]) { $Args[0] } else { "project=$ProjectKey AND issuetype != Epic" }
        $found = Search-Jql $jql "labels"
        $bySize = @{ "s" = 0; "m" = 0; "l" = 0; "xl" = 0 }
        $total = 0; $sized = 0
        foreach ($i in $found) {
            foreach ($lab in @($i.fields.labels)) {
                if ($lab -match '^size-(s|m|l|xl)$') { $sz = $Matches[1]; $bySize[$sz]++; $total += $SizeTokens[$sz]; $sized++ }
            }
        }
        Write-Host "estimated_tokens=$total sized_items=$sized s=$($bySize['s']) m=$($bySize['m']) l=$($bySize['l']) xl=$($bySize['xl'])"
        if ($script:SearchTruncated) { Write-Host "WARNING|more than $($found.Count) issues match; the estimate covers the first $($found.Count)" }
    }

    "create-bug" {
        # Bugs outrank new development: priority Highest. Also carries ODC
        # classification (-Odc) as odc-* labels + a description block, and the
        # parent story's FR labels (-Fr) so the bug traces to its requirement
        # in the RTM. Labels make Jira queryable: labels = "odc-impact-security"
        # or labels = "FR-1.1".
        $odcLabels = Get-OdcLabels $Odc
        $odcBlock  = Get-OdcBlock $Odc
        $frLabels = Get-FrLabels $Fr
        $desc = $Args[1]
        if ($odcBlock) { $desc = "$desc`n`n$odcBlock" }
        $refsBlock = Get-RefsBlock $Refs
        if ($refsBlock) { $desc = "$desc`n`n$refsBlock" }
        if ($AgentName) { $desc = "$desc`n`nCreated by factory agent: $AgentName" }
        $labels = @()
        if ($AgentName) { $labels += "factory-agent-$AgentName" }
        $labels += $odcLabels
        $labels += $frLabels
        # Work-source gate: bugs are AI-fixed by the developer agent, so they are
        # marked like stories/tasks (default AI-generated; -Source Manual for a
        # human-owned bug the agent must not touch).
        if ($Source -and $Source.Trim().ToLower() -eq "manual") { $labels += "factory-manual" }
        else { $labels += "factory-ai-generated" }
        $labels = @($labels | Select-Object -Unique)
        $fields = @{
            project     = @{ key = $ProjectKey }
            summary     = $Args[0]
            description = (ConvertTo-Adf $desc)
            issuetype   = @{ name = "Bug" }
            priority    = @{ name = "Highest" }
        }
        if ($labels.Count -gt 0) { $fields.labels = $labels }
        # EPIC-LEVEL bug: an integration/cross-story defect belongs UNDER its
        # epic. Team-managed Jira allows Bug->Epic as a real parent (unlike
        # Bug->Story), so nest it there when -Epic is given.
        if ($Epic) { $fields.parent = @{ key = $Epic } }
        $result = Invoke-JiraSafe -Method POST -Path "/rest/api/3/issue" -Body @{ fields = $fields }
        $key = if ($result) { $result.key } else { $null }
        if (-not $key) {
            $key = New-Issue -IssueType "Bug" -Summary $Args[0] -Description $desc -ParentKey $Epic -ExtraLabels (@($odcLabels) + @($frLabels))
        }
        if ($Epic) { Write-Host "parented $key -> $Epic (epic-level bug)" }
        # STORY-LEVEL: the positional arg is the story (or comma-separated stories)
        # this bug was raised against. A Story can't be a Bug's parent in
        # team-managed Jira, so tag each with a "Relates" link (shown on both).
        if ($Args[2]) {
            foreach ($story in ($Args[2] -split ",")) {
                $s = $story.Trim()
                if (-not $s) { continue }
                $body = @{ type = @{ name = "Relates" }; inwardIssue = @{ key = $s }; outwardIssue = @{ key = $key } }
                Invoke-Jira -Method POST -Path "/rest/api/3/issueLink" -Body $body | Out-Null
                Write-Host "linked $key -> $s (Relates)"
            }
        }
        Write-Host $key
    }

    "classify-bug" {
        # Retro-apply ODC + FR labels to an existing bug: classify-bug <KEY>
        # with -Odc "..." and/or -Fr "...". Adds labels + appends an ODC comment.
        $key = $Args[0]
        if (-not $key) { Write-Error "Usage: classify-bug <KEY> -Odc '...' [-Fr '...']"; exit 1 }
        $odcLabels = Get-OdcLabels $Odc
        $odcBlock  = Get-OdcBlock $Odc
        $newLabels = @(@($odcLabels) + @(Get-FrLabels $Fr) | Select-Object -Unique)
        if ($newLabels.Count -eq 0) { Write-Error "Nothing to classify - pass -Odc and/or -Fr."; exit 1 }
        $existing = Invoke-Jira -Method GET -Path "/rest/api/3/issue/$($key)?fields=labels"
        $merged = @(@($existing.fields.labels) + $newLabels | Select-Object -Unique)
        Invoke-Jira -Method PUT -Path "/rest/api/3/issue/$key" -Body @{ fields = @{ labels = $merged } } | Out-Null
        if ($odcBlock) {
            Invoke-Jira -Method POST -Path "/rest/api/3/issue/$key/comment" -Body @{ body = (ConvertTo-Adf $odcBlock) } | Out-Null
        }
        Write-Host "OK - $key classified: $($newLabels -join ', ')"
    }

    "link-refs" {
        # JIRA IS THE SINGLE NAVIGATION HUB: write/refresh the "Reference Links"
        # block on an issue's description so a human on the board clicks straight
        # through to the Confluence pages, the UX visual prototype, the Penpot
        # canvas, the repo or the dashboards - instead of hunting five platforms.
        #   link-refs <KEY[,KEY...]> "Label=url" ["Label2=url2" ...]
        #   link-refs "<jql>" -Refs "Requirements=url;Visual Prototype=url"
        # Idempotent: re-running REPLACES the block (later phases publish more
        # documents), leaving the rest of the description untouched. A url of
        # MISSING is skipped, so an unpublished page is simply absent until the
        # next refresh.
        $target = $Args[0]
        if (-not $target) { Write-Error "Usage: link-refs <KEY[,KEY] | '<jql>'> 'Label=url' ['Label2=url2' ...]  (or -Refs 'Label=url;Label2=url2')"; exit 1 }
        $specs = @()
        if ($Args.Count -gt 1) { $specs += @($Args[1..($Args.Count - 1)]) }
        if ($Refs) { $specs += $Refs }
        $block = Get-RefsBlock $specs
        if (-not $block) { Write-Error "No usable 'Label=url' pairs (MISSING urls are skipped) - nothing to write."; exit 1 }
        # A Jira key is <PROJ>-<n>; anything else is treated as JQL.
        $isKeys = $true
        foreach ($t in ($target -split ",")) { if ($t.Trim() -notmatch '^[A-Za-z][A-Za-z0-9_]*-[0-9]+$') { $isKeys = $false } }
        if ($isKeys) {
            $keys = @($target -split "," | ForEach-Object { $_.Trim().ToUpper() } | Where-Object { $_ })
        } else {
            $found = Search-Jql $target "key"
            $keys  = @($found | ForEach-Object { $_.key })
            if ($script:SearchTruncated) { Write-Host "WARNING|more than $($keys.Count) issues match; links go to the first $($keys.Count)" }
        }
        if ($keys.Count -eq 0) { Write-Host "No issues matched - no links written."; exit 0 }
        $ok = 0; $failed = @()
        foreach ($k in $keys) {
            $issue = Invoke-JiraSafe -Method GET -Path "/rest/api/3/issue/$($k)?fields=description"
            if (-not $issue) { $failed += $k; continue }
            $doc = Set-AdfRefs $issue.fields.description $block
            if (Invoke-JiraTry -Method PUT -Path "/rest/api/3/issue/$k" -Body @{ fields = @{ description = $doc } }) { $ok++ }
            else { $failed += $k }
        }
        Write-Host "OK - $(@(Get-RefPairs $specs).Count) reference link(s) written to $ok issue(s)"
        if ($failed.Count -gt 0) { Write-Host "  WARNING not updated: $($failed -join ', ')" }
    }

    "search" {
        # JQL search -> one line per issue: KEY|TYPE|STATUS|PRIORITY|PARENT|labels|summary
        # (RTM + board-state helper). Usage: search "<jql>" [maxIssues]
        # maxIssues caps the result (default 1000); every page up to it is read. If the cap cuts the
        # result short, a last line "WARNING|..." says so (it has 2 fields, so parsers skip it).
        $jql = $Args[0]
        if (-not $jql) { Write-Error "Usage: search '<jql>' [maxIssues]"; exit 1 }
        $max = if ($Args[1]) { [int]$Args[1] } else { 1000 }
        $found = Search-Jql $jql "summary,status,issuetype,priority,labels,parent" $max
        foreach ($i in $found) {
            $labels = ($i.fields.labels -join ",")
            $parent = if ($i.fields.parent) { $i.fields.parent.key } else { "" }
            Write-Host ("{0}|{1}|{2}|{3}|{4}|{5}|{6}" -f $i.key, $i.fields.issuetype.name, $i.fields.status.name, ($i.fields.priority.name), $parent, $labels, $i.fields.summary)
        }
        if ($script:SearchTruncated) { Write-Host "WARNING|more than $max issues match; showing the first $max" }
    }

    "link" {
        # link <FROM-KEY> <TO-KEY> [linkTypeName]   default: Relates
        $from = $Args[0]
        $to   = $Args[1]
        if (-not $from -or -not $to) { Write-Error "Usage: link <FROM-KEY> <TO-KEY> [linkTypeName]"; exit 1 }
        $type = if ($Args[2]) { $Args[2] } else { "Relates" }
        Invoke-Jira -Method POST -Path "/rest/api/3/issueLink" -Body @{ type = @{ name = $type }; inwardIssue = @{ key = $to }; outwardIssue = @{ key = $from } } | Out-Null
        Write-Host "OK - linked $from -> $to ($type)"
    }

    "transition" {
        $issueKey   = $Args[0]
        $targetName = $Args[1]
        $tr = Invoke-Jira -Method GET -Path "/rest/api/3/issue/$issueKey/transitions"
        $match = $tr.transitions | Where-Object { $_.name -eq $targetName -or $_.to.name -eq $targetName } | Select-Object -First 1
        if (-not $match) {
            $avail = ($tr.transitions | ForEach-Object { $_.name }) -join ", "
            Write-Error "No transition to '$targetName' from current status of $issueKey. Available: $avail"
            exit 1
        }
        Invoke-Jira -Method POST -Path "/rest/api/3/issue/$issueKey/transitions" -Body @{ transition = @{ id = $match.id } } | Out-Null
        if ($AgentName) {
            $note = "Status -> $targetName - by factory agent: $AgentName"
            Invoke-Jira -Method POST -Path "/rest/api/3/issue/$issueKey/comment" -Body @{ body = (ConvertTo-Adf $note) } | Out-Null
        }
        Write-Host "$issueKey -> $targetName"
    }

    "transitions" {
        # transitions <issueKey> -> one line per move Jira allows from the issue's current status,
        # "<id>|<transition name>|<target status>". Read-only. Used by the Factory Console to offer
        # a human-owned (factory-manual) item exactly the moves its workflow allows.
        $issueKey = $Args[0]
        if (-not $issueKey) { Write-Error "Usage: transitions <issueKey>"; exit 1 }
        $tr = Invoke-Jira -Method GET -Path "/rest/api/3/issue/$issueKey/transitions"
        foreach ($t in $tr.transitions) { Write-Host ("{0}|{1}|{2}" -f $t.id, $t.name, $t.to.name) }
    }

    "history" {
        # history <issueKey> -> the issue's status changes and its comments, oldest first, one line
        # each: "STATUS|<time>|<from>|<to>" and "COMMENT|<time>|<text on one line>". Read-only. Lets
        # the Factory Console show rework that sat in Return to Development for only seconds (the
        # coordinator picks it up at once), with the rejecting agent's reason from its comment.
        $issueKey = $Args[0]
        if (-not $issueKey) { Write-Error "Usage: history <issueKey>"; exit 1 }
        $rows = New-Object System.Collections.ArrayList
        $startAt = 0
        for ($page = 0; $page -lt 50; $page++) {
            $cl = Invoke-Jira -Method GET -Path "/rest/api/3/issue/$issueKey/changelog?startAt=$startAt&maxResults=100"
            foreach ($v in @($cl.values)) {
                foreach ($it in @($v.items)) {
                    if ($it.field -eq "status") { [void]$rows.Add([pscustomobject]@{ at = [string]$v.created; line = ("STATUS|{0}|{1}|{2}" -f $v.created, $it.fromString, $it.toString) }) }
                }
            }
            $startAt += @($cl.values).Count
            if ($cl.isLast -or @($cl.values).Count -eq 0) { break }
        }
        $startAt = 0
        for ($page = 0; $page -lt 50; $page++) {
            $cm = Invoke-Jira -Method GET -Path "/rest/api/3/issue/$issueKey/comment?startAt=$startAt&maxResults=100&orderBy=created"
            foreach ($c in @($cm.comments)) {
                $text = ((Get-AdfText $c.body) -replace '[\r\n|]+', ' ').Trim()
                if ($text.Length -gt 500) { $text = $text.Substring(0, 500) }
                [void]$rows.Add([pscustomobject]@{ at = [string]$c.created; line = ("COMMENT|{0}|{1}" -f $c.created, $text) })
            }
            $startAt += @($cm.comments).Count
            if ($startAt -ge [int]$cm.total -or @($cm.comments).Count -eq 0) { break }
        }
        # A status change and the attribution comment made with it share a timestamp to the second;
        # keep the change first. Jira's timestamps sort correctly as text (same zone, fixed width).
        foreach ($r in ($rows | Sort-Object @{ Expression = { $_.at } }, @{ Expression = { if ($_.line.StartsWith("STATUS")) { 0 } else { 1 } } })) {
            Write-Host $r.line
        }
    }

    "comment" {
        $text = $Args[1]
        if ($AgentName) { $text = "[factory agent: $AgentName] $text" }
        Invoke-Jira -Method POST -Path "/rest/api/3/issue/$($Args[0])/comment" -Body @{ body = (ConvertTo-Adf $text) } | Out-Null
        Write-Host "Commented on $($Args[0])"
    }

    "info" {
        $i = Invoke-Jira -Method GET -Path "/rest/api/3/issue/$($Args[0])?fields=summary,status,issuetype,parent"
        Write-Host "$($i.key) [$($i.fields.issuetype.name)] $($i.fields.summary) - $($i.fields.status.name)"
    }

    "board" {
        $b = Invoke-Jira -Method GET -Path "/rest/agile/1.0/board?projectKeyOrId=$ProjectKey"
        if (-not $b.values -or $b.values.Count -eq 0) {
            Write-Error "No board found for project $ProjectKey. Create a Kanban board in Jira first."
            exit 1
        }
        Write-Host $b.values[0].id
    }

    "board-url" {
        # The board's real address, for state.json links.jira_board_url and every "Board=" link.
        # Never build it by hand: company-managed projects live under /jira/software/c/projects/,
        # team-managed ones under /jira/software/projects/, and both need the board id - the bare
        # ".../projects/KEY/boards" is a 404. No board yet: the project's issue list, which always opens.
        $p = Invoke-JiraSafe -Method GET -Path "/rest/api/3/project/$ProjectKey"
        if (-not $p) { Write-Error "Project $ProjectKey not found."; exit 1 }
        $seg = if ($p.style -eq "next-gen") { "projects" } else { "c/projects" }
        $b = Invoke-JiraSafe -Method GET -Path "/rest/agile/1.0/board?projectKeyOrId=$ProjectKey"
        if ($b -and $b.values -and $b.values.Count -gt 0) {
            Write-Host "$Site/jira/software/$seg/$ProjectKey/boards/$($b.values[0].id)"
        } else {
            Write-Host "$Site/browse/$ProjectKey"
        }
    }

    "statuses" {
        # List the distinct status names available on the project's board.
        $resp = Invoke-Jira -Method GET -Path "/rest/api/3/project/$ProjectKey/statuses"
        $names = @($resp | ForEach-Object { $_.statuses } | ForEach-Object { $_.name } | Select-Object -Unique)
        Write-Host ($names -join ", ")
    }

    "ensure-status" {
        # ensure-status <name> [category]  (category = TODO|IN_PROGRESS|DONE)
        # Best-effort: the factory's 4-stage flow needs a 'Verification' column.
        # Company-managed projects accept the create-statuses API; team-managed
        # (next-gen) boards usually require adding the column in the UI, so on
        # any failure we print the exact click-path instead of pretending.
        $name     = $Args[0]
        $category = if ($Args[1]) { $Args[1].ToUpper() } else { "IN_PROGRESS" }
        if (-not $name) { Write-Error "Usage: -Project <KEY> ensure-status <name> [TODO|IN_PROGRESS|DONE]"; exit 1 }

        $existingResp = Invoke-Jira -Method GET -Path "/rest/api/3/project/$ProjectKey/statuses"
        $existing = @($existingResp | ForEach-Object { $_.statuses } | ForEach-Object { $_.name } | Select-Object -Unique)
        if ($existing -contains $name) { Write-Host "EXISTS - '$name' already on $ProjectKey"; return }

        $proj = Invoke-Jira -Method GET -Path "/rest/api/3/project/$ProjectKey"
        $body = @{
            scope    = @{ type = "PROJECT"; project = @{ id = "$($proj.id)" } }
            statuses = @(@{ name = $name; statusCategory = $category })
        }
        $created = Invoke-JiraSafe -Method POST -Path "/rest/api/3/statuses" -Body $body

        # Creating the status entity is not enough on a team-managed board - it
        # only counts if it actually lands on the workflow/board. Re-check.
        $afterResp = Invoke-Jira -Method GET -Path "/rest/api/3/project/$ProjectKey/statuses"
        $after = @($afterResp | ForEach-Object { $_.statuses } | ForEach-Object { $_.name } | Select-Object -Unique)
        if ($after -contains $name) {
            Write-Host "CREATED - '$name' is now a usable status on $ProjectKey"
        }
        else {
            $verb = if ($created) { "created the status entity but it did NOT attach to the board" } else { "could not create the status" }
            Write-Host "MANUAL - $verb ($ProjectKey is team-managed; its workflow is UI-only)."
            Write-Host "Add the column by hand (one time):"
            Write-Host "  Jira -> your board -> click '+ Add column' (top-right of the board)"
            Write-Host "  -> name it '$name' -> drag it between 'In Progress' and 'Done'."
            Write-Host "  (Alt: Project settings -> Columns.)  Then re-run any transition to '$name'."
            exit 2
        }
    }

    "ensure-fields" {
        # Best-effort create the factory's 3 named custom fields and print the
        # ids to paste into config.local.ps1 (JIRA_FIELD_*). The LABELS remain
        # the source of truth (size-*, FR-*, factory-ai-generated/manual); these
        # fields are display polish. On a team-managed project the field is
        # created globally but you must still ADD it to the project's issue-type
        # screens in the UI before values will show - steps printed at the end.
        $existing = Invoke-Jira -Method GET -Path "/rest/api/3/field"
        $byName = @{}
        foreach ($f in $existing) { if ($f.name) { $byName[$f.name] = $f.id } }
        $float = "com.atlassian.jira.plugin.system.customfieldtypes:float"
        $text  = "com.atlassian.jira.plugin.system.customfieldtypes:textfield"
        $srchN = "com.atlassian.jira.plugin.system.customfieldtypes:exactnumber"
        $srchT = "com.atlassian.jira.plugin.system.customfieldtypes:textsearcher"
        $want = @(
            @{ Name = "Expected Tokens"; Type = $float; Searcher = $srchN; Env = "JIRA_FIELD_EXPTOKEN"; Desc = "Ballpark token estimate for this item." },
            @{ Name = "RTM Tag";         Type = $text;  Searcher = $srchT; Env = "JIRA_FIELD_RTM";      Desc = "Requirement id(s) this item covers (RTM)." },
            @{ Name = "Source";          Type = $text;  Searcher = $srchT; Env = "JIRA_FIELD_SOURCE";   Desc = "AI-generated or Manual." }
        )
        $lines = @()
        $fieldIds = @()
        foreach ($w in $want) {
            if ($byName.ContainsKey($w.Name)) {
                $id = $byName[$w.Name]
                Write-Host "EXISTS  $($w.Name) = $id"
            }
            else {
                $body = @{ name = $w.Name; description = $w.Desc; type = $w.Type; searcherKey = $w.Searcher }
                $created = Invoke-JiraSafe -Method POST -Path "/rest/api/3/field" -Body $body
                if ($created) { $id = $created.id; Write-Host "CREATED $($w.Name) = $id" }
                else { $id = "<create-in-UI>"; Write-Host "MANUAL  $($w.Name) - could not create via API (needs Jira admin)" }
            }
            $lines += "`$env:$($w.Env) = `"$id`""
            if ($id -notlike "*UI*") { $fieldIds += $id }
        }
        Write-Host ""
        Write-Host "Add these to .claude/jira/config.local.ps1 so create-story/create-task populate the fields:"
        $lines | ForEach-Object { Write-Host "  $_" }
        Write-Host ""
        # Company-managed projects expose a screens REST API - add the fields to the
        # project's screens so values SHOW on the cards. Team-managed has no screen
        # API, so the query returns nothing and we print the manual UI step instead.
        $addedToScreen = $false
        if ($ProjectKey -and $fieldIds.Count -gt 0) {
            $scr = Invoke-JiraSafe -Method GET -Path "/rest/api/3/screens?maxResults=100&queryString=$ProjectKey"
            if ($scr -and $scr.values -and @($scr.values).Count -gt 0) {
                foreach ($s in $scr.values) {
                    $tabs = Invoke-JiraSafe -Method GET -Path "/rest/api/3/screens/$($s.id)/tabs"
                    if (-not $tabs -or @($tabs).Count -eq 0) { continue }
                    $tabId = $tabs[0].id
                    foreach ($fid in $fieldIds) {
                        Invoke-JiraSafe -Method POST -Path "/rest/api/3/screens/$($s.id)/tabs/$tabId/fields" -Body @{ fieldId = $fid } | Out-Null
                    }
                    Write-Host "  added fields to screen $($s.id) ($($s.name))"
                    $addedToScreen = $true
                }
            }
        }
        if (-not $addedToScreen) {
            Write-Host "Then add each field to the board's cards (team-managed - no screen API):"
            Write-Host "  Project settings -> Issue types -> Story (and Task) -> drag 'Expected Tokens', 'RTM Tag', 'Source' onto the screen -> Save."
        }
    }

    "setup-board" {
        # Map the 10 factory statuses to board columns in order (Parked, To Do,
        # Ready for Development, Human Review, Return to Development,
        # In Development, Code Review,
        # QA Review, PM Review, Done). Uses the internal greenhopper endpoint the
        # board UI uses - the PUBLIC REST API has no board-column surface. Resolves
        # status ids by NAME so it is site-independent, and is idempotent.
        $order = @("Parked","To Do","Ready for Development","Human Review","Return to Development","In Development","Code Review","QA Review","PM Review","Done")
        $allStatuses = Invoke-Jira -Method GET -Path "/rest/api/3/status"
        $idByName = @{}
        foreach ($s in $allStatuses) { if ($s.name -and -not $idByName.ContainsKey($s.name)) { $idByName[$s.name] = $s.id } }
        $boardResp = Invoke-Jira -Method GET -Path "/rest/agile/1.0/board?projectKeyOrId=$ProjectKey"
        if (-not $boardResp.values -or $boardResp.values.Count -eq 0) { Write-Error "No board found for $ProjectKey"; exit 1 }
        $boardId = $boardResp.values[0].id
        $cols = @()
        foreach ($n in $order) {
            if (-not $idByName.ContainsKey($n)) { Write-Host "  skip (status missing): $n (run ensure-workflow first)"; continue }
            $cols += @{ name = $n; mappedStatuses = @(@{ id = "$($idByName[$n])" }); min = ""; max = ""; isKanPlanColumn = $false }
        }
        $body = @{ rapidViewId = $boardId; mappedColumns = $cols; currentStatisticsField = @{ id = "none_" } }
        $headers = Get-AuthHeader
        $headers["X-Atlassian-Token"] = "no-check"
        try {
            Invoke-RestMethod -Uri "$Site/rest/greenhopper/1.0/rapidviewconfig/columns" -Method PUT -Headers $headers -Body ($body | ConvertTo-Json -Depth 6) | Out-Null
            Write-Host "OK - board $boardId columns set ($($cols.Count) factory columns, in order)"
        } catch {
            Write-Host "MANUAL - could not set board columns via API ($($_.Exception.Message))."
            Write-Host "  Board settings -> Columns: create columns $($order -join ', ') each mapped to the same-named status."
        }
    }

    "clean-statuses" {
        # Delete ORPHANED project-scoped statuses (created via ensure-status but
        # never attached to the board/workflow). Safe: only project-scoped
        # statuses with ZERO usages are candidates, and Jira itself refuses to
        # delete any status still bound to a workflow (caught + reported).
        $proj = Invoke-Jira -Method GET -Path "/rest/api/3/project/$ProjectKey"
        $res = Invoke-Jira -Method GET -Path "/rest/api/3/statuses/search?projectId=$($proj.id)&expand=usages&maxResults=200"
        $orphans = @($res.values | Where-Object { $_.scope.type -eq "PROJECT" -and (-not $_.usages -or @($_.usages).Count -eq 0) })
        if ($orphans.Count -eq 0) { Write-Host "No orphaned project statuses to clean."; return }
        Write-Host "Candidate orphans (project-scoped, zero usages):"
        $orphans | ForEach-Object { Write-Host "  $($_.id)  $($_.name)" }
        $deleted = 0; $skipped = 0
        foreach ($o in $orphans) {
            try {
                Invoke-RestMethod -Uri "$Site/rest/api/3/statuses?id=$($o.id)" -Method DELETE -Headers (Get-AuthHeader) -ErrorAction Stop | Out-Null
                Write-Host "  deleted: $($o.name) ($($o.id))"; $deleted++
            } catch {
                Write-Host "  skipped (still in use / protected): $($o.name) ($($o.id))"; $skipped++
            }
        }
        Write-Host "OK - deleted $deleted orphan(s), skipped $skipped in-use."
    }

    "backfill-label" {
        # Add a label to every matching issue (merging, idempotent). Used to
        # retrofit e.g. `factory-ai-generated` onto issues created before the
        # source-gate existed. Default scope = all non-Epic issues in the project.
        $label = $Args[0]
        if (-not $label) { Write-Error "Usage: -Project <KEY> backfill-label <label> [jql]"; exit 1 }
        $jql = if ($Args[1]) { $Args[1] } else { "project=$ProjectKey AND issuetype != Epic" }
        $found = Search-Jql $jql "labels"
        if ($script:SearchTruncated) { Write-Host "WARNING|more than $($found.Count) issues match; labelling the first $($found.Count)" }
        $added = 0; $skipped = 0
        foreach ($i in $found) {
            $existing = @($i.fields.labels)
            if ($existing -contains $label) { $skipped++; continue }
            $merged = @($existing + $label | Select-Object -Unique)
            Invoke-Jira -Method PUT -Path "/rest/api/3/issue/$($i.key)" -Body @{ fields = @{ labels = $merged } } | Out-Null
            $added++
        }
        Write-Host "OK - '$label' added to $added issue(s), $skipped already had it (scope: $jql)"
    }

    "ensure-workflow" {
        # ONE-TIME SITE SETUP (idempotent, needs Jira admin): global statuses +
        # the saved "Software Factory Workflow" + its workflow scheme. Every
        # company-managed factory project then shares this ONE workflow -
        # nothing is re-created per project.
        # Flow: To Do -> Ready for Development -> Human Review -> In Development
        #       -> Code Review -> QA Review -> PM Review -> Done  (+ Parked)
        # Rejections from Code/QA/PM Review land in "Return to Development" - the
        # rework lane. The coordinator auto-dispatches it first (rework -> bugs ->
        # new work); exhausting the fix budget moves the story to Parked, which
        # only the human moves out of (as with Human Review).
        $wanted = @(
            @{ n = "To Do";                  c = "TODO" },
            @{ n = "Ready for Development";  c = "TODO" },
            @{ n = "Human Review";           c = "TODO" },
            @{ n = "Return to Development";  c = "TODO" },
            @{ n = "In Development";         c = "IN_PROGRESS" },
            @{ n = "Code Review";           c = "IN_PROGRESS" },
            @{ n = "QA Review";             c = "IN_PROGRESS" },
            @{ n = "PM Review";             c = "IN_PROGRESS" },
            @{ n = "Parked";                c = "TODO" },
            @{ n = "Done";                  c = "DONE" }
        )
        # 1) ensure each status exists at GLOBAL scope; collect ids in order.
        $ids = @{}
        foreach ($w in $wanted) {
            $st = Get-GlobalStatus $w.n
            if (-not $st) {
                $body = @{ scope = @{ type = "GLOBAL" }; statuses = @(@{ name = $w.n; statusCategory = $w.c; description = "Software Factory stage" }) }
                $made = Invoke-JiraSafe -Method POST -Path "/rest/api/3/statuses" -Body $body
                if ($made) { $st = @($made)[0]; Write-Host "  status created: $($w.n) (id $($st.id))" }
                else { Write-Error "Could not create global status '$($w.n)' (needs Jira admin)."; exit 1 }
            } else { Write-Host "  status exists : $($w.n) (id $($st.id))" }
            $ids[$w.n] = "$($st.id)"
        }

        # 2) the saved workflow itself.
        $wfSearch = Invoke-JiraSafe -Method GET -Path "/rest/api/3/workflow/search?maxResults=100"
        $wfExists = $wfSearch -and (@($wfSearch.values | Where-Object { $_.id.name -eq $FactoryWorkflowName }).Count -gt 0)
        if ($wfExists) {
            # The workflow exists - but it may predate a status we have since added
            # to $wanted. Creating the global status is NOT enough: until it is in
            # the WORKFLOW, no issue can transition to it and setup-board skips its
            # column (GET /rest/api/3/status only lists workflow-attached statuses).
            # So diff and, if anything is missing, PUSH AN UPDATE.
            Write-Host "  workflow exists: $FactoryWorkflowName"
            $wfEntityId = (@($wfSearch.values | Where-Object { $_.id.name -eq $FactoryWorkflowName })[0]).id.entityId
            $full = Invoke-JiraSafe -Method POST -Path "/rest/api/3/workflows" -Body @{ workflowIds = @($wfEntityId) }
            if ($full -and $full.workflows -and $full.workflows.Count -gt 0) {
                $w0 = $full.workflows[0]
                $haveNames = @($full.statuses | ForEach-Object { $_.name })
                $missing = @($wanted | Where-Object { $haveNames -notcontains $_.n })
                if ($missing.Count -eq 0) {
                    Write-Host "  workflow up to date ($($w0.statuses.Count) statuses)"
                } else {
                    Write-Host "  workflow missing $($missing.Count) status(es): $(($missing | ForEach-Object { $_.n }) -join ', ') - updating"
                    # Preserve every existing status/transition verbatim; append only.
                    $stPayload = @()
                    foreach ($s0 in $full.statuses) {
                        $stPayload += @{ id = $s0.id; statusReference = $s0.statusReference; name = $s0.name; statusCategory = $s0.statusCategory }
                    }
                    $wfStatuses = @(); $maxX = 0
                    foreach ($ws in $w0.statuses) {
                        $wfStatuses += @{ statusReference = $ws.statusReference; layout = $ws.layout }
                        if ($ws.layout.x -gt $maxX) { $maxX = $ws.layout.x }
                    }
                    $trans = @(); $maxT = 0
                    foreach ($t in $w0.transitions) {
                        $trans += @{ id = $t.id; type = $t.type; name = $t.name; toStatusReference = $t.toStatusReference; links = @($t.links) }
                        if ([int]$t.id -gt $maxT) { $maxT = [int]$t.id }
                    }
                    foreach ($m in $missing) {
                        $ref = [guid]::NewGuid().ToString()
                        $maxX += 160; $maxT += 10
                        $stPayload  += @{ id = $ids[$m.n]; statusReference = $ref; name = $m.n; statusCategory = $m.c }
                        $wfStatuses += @{ statusReference = $ref; layout = @{ x = $maxX; y = 0 } }
                        $trans      += @{ id = "$maxT"; type = "GLOBAL"; name = $m.n; toStatusReference = $ref; links = @() }
                    }
                    $upd = @{
                        statuses  = $stPayload
                        workflows = @(@{
                            id               = $w0.id
                            version          = $w0.version
                            name             = $w0.name
                            description      = $w0.description
                            statuses         = $wfStatuses
                            transitions      = $trans
                            startPointLayout = $w0.startPointLayout
                        })
                    }
                    $res = Invoke-JiraSafe -Method POST -Path "/rest/api/3/workflows/update" -Body $upd
                    if ($res) { Write-Host "  workflow updated: now $($res.workflows[0].statuses.Count) statuses" }
                    else { Write-Host "  MANUAL - could not update the workflow via API; add the status(es) above in the workflow editor, then re-run setup-board." }
                }
            }
        } else {
            # Bulk-create API (POST /rest/api/3/workflows/create - NOTE: plain
            # POST /workflows is the bulk READ). Payload contract learned live:
            # statusReference must be a client-generated UUID; existing statuses
            # attach via their numeric `id` alongside it. Transitions: one
            # INITIAL into To Do + one GLOBAL per status (any -> status; process
            # discipline + the Human Review gate live in the factory, not Jira
            # conditions).
            $uuid = @{}
            foreach ($w in $wanted) { $uuid[$w.n] = [guid]::NewGuid().ToString() }
            $stStatuses = @(); $wfStatuses = @(); $transitions = @(); $x = 0; $tid = 10
            $transitions += @{ id = "1"; type = "INITIAL"; name = "Create"; toStatusReference = $uuid["To Do"]; links = @() }
            foreach ($w in $wanted) {
                $ref = $uuid[$w.n]
                $stStatuses += @{ id = $ids[$w.n]; statusReference = $ref; name = $w.n; statusCategory = $w.c }
                $wfStatuses += @{ statusReference = $ref; layout = @{ x = $x; y = 0 } }
                $tid += 10
                $transitions += @{ id = "$tid"; type = "GLOBAL"; name = $w.n; toStatusReference = $ref; links = @() }
                $x += 160
            }
            $payload = @{
                scope     = @{ type = "GLOBAL" }
                statuses  = $stStatuses
                workflows = @(@{
                    name             = $FactoryWorkflowName
                    description      = "Factory delivery flow: human-gated development, PR review, QA/PM promotion gates, Parked holding pen."
                    statuses         = $wfStatuses
                    transitions      = $transitions
                    startPointLayout = @{ x = -140; y = 0 }
                })
            }
            $made = Invoke-JiraSafe -Method POST -Path "/rest/api/3/workflows/create" -Body $payload
            if ($made) {
                Write-Host "  workflow created: $FactoryWorkflowName"
            } else {
                Write-Host "  MANUAL - could not create the workflow via API. One-time UI setup (then saved forever):"
                Write-Host "    Jira Settings -> Issues -> Workflows -> Add workflow -> name it '$FactoryWorkflowName'"
                Write-Host "    -> add the 10 statuses above in order -> 'Add global transition' for each -> Publish."
                Write-Host "  Then re-run ensure-workflow to create the scheme."
                exit 2
            }
        }

        # 3) the scheme that carries the workflow onto projects.
        $scheme = Get-FactoryScheme
        if ($scheme) { Write-Host "  scheme exists  : $FactorySchemeName (id $($scheme.id))" }
        else {
            $sBody = @{ name = $FactorySchemeName; description = "Applies the Software Factory Workflow to every issue type."; defaultWorkflow = $FactoryWorkflowName }
            $s = Invoke-JiraSafe -Method POST -Path "/rest/api/3/workflowscheme" -Body $sBody
            if ($s) { Write-Host "  scheme created : $FactorySchemeName (id $($s.id))" }
            else { Write-Error "Workflow exists but scheme creation failed (needs Jira admin)."; exit 1 }
        }
        Write-Host "OK - site-level factory workflow ready; ensure-project (company style) attaches it automatically."
    }

    default {
        Write-Error "Unknown command: $Command. Run with 'test' or see .claude/jira/README.md for the command list."
        exit 1
    }
}
