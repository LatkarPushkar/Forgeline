# =====================================================================
# Requirement Traceability Matrix (RTM) generator.
# Assembles a traceability matrix + Orthogonal Defect Classification (ODC)
# analysis from Jira (labels are the source of truth) and the requirements
# document, and writes markdown for publishing to Confluence.
# =====================================================================
# Usage:
#   rtm.ps1 <projectKey> <outMd> [requirementsMd]
#
# How traceability is carried (see jira.ps1):
#   - Stories carry FR labels ("FR-1.1") -> requirement coverage.
#   - Bugs carry FR labels (their parent story's requirement) + odc-* labels
#     (activity/trigger/type/qualifier/impact) -> defect trace + ODC.
# So the matrix is built from live Jira labels + the requirements text.
# Rules: ASCII only. Read-only against Jira.
# =====================================================================

param(
    [Parameter(Mandatory = $true, Position = 0)][string]$ProjectKey,
    [Parameter(Mandatory = $true, Position = 1)][string]$OutMd,
    [Parameter(Position = 2)][string]$RequirementsMd
)

$ErrorActionPreference = "Stop"
$jira = Join-Path $PSScriptRoot "jira.ps1"

# --- pull stories + bugs from Jira (KEY|TYPE|STATUS|PRIO|parent|labels|summary)
function Get-Issues([string]$jql) {
    $lines = & powershell -ExecutionPolicy Bypass -File $jira -Project $ProjectKey search $jql 500
    $out = @()
    foreach ($l in $lines) {
        $p = $l -split "\|", 7
        if ($p.Count -lt 7) { continue }
        $out += [pscustomobject]@{
            Key = $p[0]; Type = $p[1]; Status = $p[2]; Priority = $p[3];
            Parent = $p[4]; Labels = @($p[5] -split "," | Where-Object { $_ }); Summary = $p[6]
        }
    }
    return $out
}

$stories = @(Get-Issues "project=$ProjectKey AND issuetype=Story ORDER BY key ASC")
$bugs    = @(Get-Issues "project=$ProjectKey AND issuetype=Bug ORDER BY key ASC")

function FrOf($issue) { @($issue.Labels | Where-Object { $_ -match '^FR-' } | ForEach-Object { $_.ToUpper() }) }
function OdcOf($bug, $attr) { ($bug.Labels | Where-Object { $_ -match "^odc-$attr-" } | ForEach-Object { $_ -replace "^odc-$attr-", "" }) -join "," }

# --- requirement text (optional) ---------------------------------------------
$frText = @{}
if ($RequirementsMd -and (Test-Path $RequirementsMd)) {
    foreach ($line in (Get-Content $RequirementsMd)) {
        if ($line -match '(FR-\d+\.\d+)\s+(.+)$') { $frText[$Matches[1].ToUpper()] = $Matches[2].Trim() }
    }
}

# --- collect the full FR set (from stories + requirements) -------------------
$allFr = @{}
foreach ($s in $stories) { foreach ($f in (FrOf $s)) { $allFr[$f] = $true } }
foreach ($f in $frText.Keys) { $allFr[$f] = $true }
$frList = @($allFr.Keys | Sort-Object)

$doneStatuses = @("Done", "Closed", "Resolved")

# --- build the matrix ---------------------------------------------------------
$md = @()
$md += "# Requirement Traceability Matrix"
$md += ""
$md += "Generated from live Jira labels (project **$ProjectKey**). Each requirement (FR) traces to the stories that cover it, their status, and any defects raised against it (classified per Orthogonal Defect Classification)."
$md += ""
$md += "## Traceability"
$md += ""
$md += "| Requirement | Description | Stories (status) | Bugs (ODC) |"
$md += "|---|---|---|---|"
foreach ($fr in $frList) {
    $covering = @($stories | Where-Object { (FrOf $_) -contains $fr })
    $storyCol = if ($covering.Count -gt 0) { ($covering | ForEach-Object { "$($_.Key) [$($_.Status)]" }) -join "<br>" } else { "**NONE - gap**" }
    $frBugs = @($bugs | Where-Object { (FrOf $_) -contains $fr })
    $bugCol = if ($frBugs.Count -gt 0) { ($frBugs | ForEach-Object { $t = OdcOf $_ "type"; $q = OdcOf $_ "qualifier"; "$($_.Key) [$($_.Status)] ($q $t)" }) -join "<br>" } else { "-" }
    $desc = if ($frText[$fr]) { $frText[$fr] } else { "" }
    $md += "| $fr | $desc | $storyCol | $bugCol |"
}
$md += ""

# --- coverage summary ---------------------------------------------------------
$covered = @($frList | Where-Object { $f = $_; @($stories | Where-Object { (FrOf $_) -contains $f }).Count -gt 0 }).Count
$md += "## Coverage summary"
$md += ""
$md += "- Requirements: **$($frList.Count)**"
$md += "- Covered by >=1 story: **$covered**"
$md += "- Uncovered (gaps): **$($frList.Count - $covered)**"
$md += "- Stories total: **$($stories.Count)** ($([int](@($stories | Where-Object { $doneStatuses -contains $_.Status }).Count)) Done)"
$md += "- Defects (Bugs): **$($bugs.Count)** ($([int](@($bugs | Where-Object { $doneStatuses -contains $_.Status }).Count)) resolved)"
$md += ""

# --- ODC defect analysis ------------------------------------------------------
$md += "## Orthogonal Defect Classification (ODC) analysis"
$md += ""
if ($bugs.Count -eq 0) {
    $md += "_No defects recorded._"
} else {
    foreach ($attr in @("activity", "type", "qualifier", "impact", "trigger")) {
        $counts = @{}
        foreach ($b in $bugs) {
            $v = OdcOf $b $attr
            if (-not $v) { $v = "(unclassified)" }
            foreach ($one in ($v -split ",")) { if ($counts.ContainsKey($one)) { $counts[$one]++ } else { $counts[$one] = 1 } }
        }
        $md += ("### By {0}" -f (Get-Culture).TextInfo.ToTitleCase($attr))
        $md += ""
        $md += "| $attr | Defects |"
        $md += "|---|---|"
        foreach ($k in ($counts.Keys | Sort-Object { -$counts[$_] })) { $md += "| $k | $($counts[$k]) |" }
        $md += ""
    }
    $md += "### Per-defect detail"
    $md += ""
    $md += "| Bug | Status | Requirement | Activity | Trigger | Type | Qualifier | Impact | Summary |"
    $md += "|---|---|---|---|---|---|---|---|---|"
    foreach ($b in $bugs) {
        $fr = (FrOf $b) -join ","
        $md += "| $($b.Key) | $($b.Status) | $fr | $(OdcOf $b 'activity') | $(OdcOf $b 'trigger') | $(OdcOf $b 'type') | $(OdcOf $b 'qualifier') | $(OdcOf $b 'impact') | $($b.Summary) |"
    }
    $md += ""
    $md += "_ODC reading: the distribution above points at process gaps - e.g. many **Missing** qualifiers found in **QA** via a **Coverage** trigger suggests strengthening earlier test coverage; an **Impact** skew toward Security/Reliability flags where hardening pays off._"
}
$md += ""
$md += "## How to query this in Jira"
$md += ""
$md += "- All stories/bugs for a requirement: ``labels = ""FR-1.1""``"
$md += "- All defects of an impact class: ``labels = ""odc-impact-security""``"
$md += "- Defects found in QA: ``labels = ""odc-activity-qa""``"
$md += "- Every factory bug: ``issuetype = Bug AND labels in (odc-type-algorithm, ...)`` or filter by ``factory-agent-*``"

Set-Content -Path $OutMd -Value ($md -join "`n") -Encoding UTF8
Write-Host "OK - RTM written to $OutMd ($($frList.Count) requirements, $($stories.Count) stories, $($bugs.Count) bugs)"
