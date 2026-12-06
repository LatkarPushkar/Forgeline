# ==============================================================================
# Factory Bitbucket Client - thin PowerShell wrapper over the Bitbucket Cloud
# REST API 2.0, plus the git push itself.
#
# Every factory Bitbucket operation goes through this one script so the
# orchestrator and agents never hand-roll HTTP calls - and so credentials are
# never embedded in git commands (tool inputs are logged to factory-audit.log
# by the pre-tool-use hook; the push here authenticates via an in-process
# http.extraHeader, so no secret ever reaches a command line, a log, or
# .git/config).
#
# Usage:
#   ./bitbucket.ps1 <command> [args...]
#
# Commands:
#   test                               Verify credentials + workspace access
#   project-exists <key>               Prints 'true' or 'false'
#   create-project <name> [key]        Create a private project in the workspace, prints its key
#   ensure-project <name> [key]        Create the project only if missing (idempotent), prints its key
#   repo-exists <slug>                 Prints 'true' or 'false'
#   create-repo <slug> [description]   Create a private repo, prints clone URL
#   ensure-repo <slug> [description]   Create only if missing, prints clone URL
#   push <localPath> <slug> [branch] [description]
#                                      Ensure repo exists, set origin, push
#                                      (branch defaults to the current branch)
#   repo-url <slug>                    Print the repo's web URL
#   enable-pipelines <slug>            Turn on Bitbucket Pipelines CI for the
#                                      repo (needs admin:repository scope)
#   --- Pull requests (need the `pullrequest` read+write scope) ---
#   create-pr <slug> <src> <dest> <title> [desc]   Open (or reuse) a PR; prints "PR <id> <url>"
#   pr-for-branch <slug> <src>         Print the open PR id for a source branch (or NONE)
#   pr-info <slug> <prId>              Print "STATE <state> <url>"
#   update-pr <slug> <prId> <desc|@file> [title]
#                                      Replace the PR description (and title, if given);
#                                      '@path' reads the description from a UTF-8 file
#   pr-diff <slug> <prId>              Print the PR's raw unified diff (what the reviewer reviews)
#   comment-pr <slug> <prId> <text>    Post a comment (the reviewer's remark)
#   approve-pr <slug> <prId>           Approve the PR
#   decline-pr <slug> <prId> [reason]  Decline the PR with a reason
#   merge-pr <slug> <prId> [strategy]  Merge (merge_commit|squash|fast_forward), closes source branch
#
# Auth (set these in config.local.ps1 - see README.md):
#   $env:BITBUCKET_WORKSPACE     workspace id, e.g. 'myteam'
#   $env:BITBUCKET_USERNAME      Bitbucket username (or Atlassian email if
#                                using an API token instead of an app password)
#   $env:BITBUCKET_APP_PASSWORD  app password or scoped Atlassian API token
#   $env:BITBUCKET_PROJECT_KEY   optional fallback - project to file repos under
#
# Per-project grouping: Bitbucket Cloud workspaces cannot be created via the
# API, so the factory gives each generated project its own PROJECT inside the
# workspace (ensure-project) and files the repo under it. Commands that create
# repos accept -Project <KEY>, which overrides BITBUCKET_PROJECT_KEY.
# ==============================================================================

param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Command,

    [string]$Project,

    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$Args
)

$ErrorActionPreference = "Stop"

# --- Load optional local config (gitignored) so env vars can be set once -------
$localConfig = Join-Path $PSScriptRoot "config.local.ps1"
if (Test-Path $localConfig) { . $localConfig }

# --- Validate credentials -----------------------------------------------------
function Assert-Env {
    $missing = @()
    foreach ($v in @("BITBUCKET_WORKSPACE", "BITBUCKET_USERNAME", "BITBUCKET_APP_PASSWORD")) {
        if (-not (Get-Item "env:$v" -ErrorAction SilentlyContinue)) { $missing += $v }
    }
    if ($missing.Count -gt 0) {
        Write-Error "Missing required env vars: $($missing -join ', '). See .claude/bitbucket/README.md"
        exit 1
    }
}

$Workspace = $env:BITBUCKET_WORKSPACE
$ApiRoot   = "https://api.bitbucket.org/2.0"
# Effective project for repo creation: -Project argument > configured fallback
$ProjectKey = if ($Project) { $Project.ToUpper() } else { $env:BITBUCKET_PROJECT_KEY }

function Get-AuthValue {
    $pair  = "$($env:BITBUCKET_USERNAME):$($env:BITBUCKET_APP_PASSWORD)"
    $bytes = [System.Text.Encoding]::ASCII.GetBytes($pair)
    return [System.Convert]::ToBase64String($bytes)
}

# Git-over-HTTPS auth differs from REST auth: scoped Atlassian API tokens
# need the literal username 'x-bitbucket-api-token-auth' (the email only
# works for the REST API). App passwords still use the real username, so
# fall back to it when the secret does not look like an API token.
function Get-GitAuthValue {
    $secret = $env:BITBUCKET_APP_PASSWORD
    $user   = $env:BITBUCKET_USERNAME
    if ($secret -like "ATATT*") { $user = "x-bitbucket-api-token-auth" }
    $bytes = [System.Text.Encoding]::ASCII.GetBytes("${user}:${secret}")
    return [System.Convert]::ToBase64String($bytes)
}

function Get-AuthHeader {
    return @{ Authorization = "Basic $(Get-AuthValue)"; "Content-Type" = "application/json"; Accept = "application/json" }
}

function Invoke-Bitbucket {
    param(
        [string]$Method,
        [string]$Path,          # path after the API root, e.g. /repositories/ws/slug
        [object]$Body = $null,
        [switch]$AllowNotFound,  # return $null on HTTP 404 instead of failing
        [switch]$AllowForbidden  # return $null on HTTP 403 instead of failing
    )
    Assert-Env
    $uri     = "$ApiRoot$Path"
    $headers = Get-AuthHeader
    try {
        if ($Body) {
            $json = $Body | ConvertTo-Json -Depth 10
            # Send UTF-8 bytes: given a string, Windows PowerShell encodes the body
            # as ISO-8859-1 and anything outside Latin-1 (arrows, emoji) arrives as '?'.
            return Invoke-RestMethod -Uri $uri -Method $Method -Headers $headers -Body ([System.Text.Encoding]::UTF8.GetBytes($json))
        }
        else {
            return Invoke-RestMethod -Uri $uri -Method $Method -Headers $headers
        }
    }
    catch {
        $resp   = $_.Exception.Response
        $status = $null
        if ($resp) { try { $status = [int]$resp.StatusCode } catch {} }
        if ($AllowNotFound -and $status -eq 404) { return $null }
        if ($AllowForbidden -and $status -eq 403) { return $null }
        $detail = ""
        if ($resp) {
            try {
                $reader = New-Object System.IO.StreamReader($resp.GetResponseStream())
                $detail = $reader.ReadToEnd()
            } catch {}
        }
        Write-Error "Bitbucket API $Method $Path failed: $($_.Exception.Message)`n$detail"
        exit 1
    }
}

# Bitbucket repo slugs are lowercase; normalize once so callers can pass the
# project name as-is.
function Get-Slug([string]$name) {
    if ([string]::IsNullOrWhiteSpace($name)) {
        Write-Error "A repository slug is required."
        exit 1
    }
    return $name.ToLower()
}

function Get-CloneUrl([string]$slug) { return "https://bitbucket.org/$Workspace/$slug.git" }
function Get-WebUrl([string]$slug)   { return "https://bitbucket.org/$Workspace/$slug" }

function Test-RepoExists([string]$slug) {
    $repo = Invoke-Bitbucket -Method GET -Path "/repositories/$Workspace/$slug" -AllowNotFound
    return ($null -ne $repo)
}

function New-Repo([string]$slug, [string]$description) {
    $body = @{ scm = "git"; is_private = $true }
    if ($description) { $body.description = $description }
    if ($ProjectKey) { $body.project = @{ key = $ProjectKey } }
    Invoke-Bitbucket -Method POST -Path "/repositories/$Workspace/$slug" -Body $body | Out-Null
}

# Derive a project key from a name: initials of the words, A-Z0-9, 2-10 chars.
# Kept identical to the Jira derivation so both tools share one key per project.
function New-BbProjectKey([string]$Name) {
    $words = ($Name -split "[^A-Za-z0-9]+") | Where-Object { $_ }
    if ($words.Count -ge 2) { $key = ($words | ForEach-Object { $_.Substring(0,1) }) -join "" }
    else { $key = $words[0].Substring(0, [Math]::Min(4, $words[0].Length)) }
    $key = ($key.ToUpper() -replace "[^A-Z0-9]", "")
    if ($key -notmatch "^[A-Z]") { $key = "P$key" }
    if ($key.Length -lt 2) { $key = ($key + "PR").Substring(0,2) }
    if ($key.Length -gt 10) { $key = $key.Substring(0,10) }
    return $key
}

function Test-BbProjectExists([string]$Key) {
    $p = Invoke-Bitbucket -Method GET -Path "/workspaces/$Workspace/projects/$Key" -AllowNotFound
    return ($null -ne $p)
}

function New-BbProject([string]$Name, [string]$Key) {
    $body = @{ name = $Name; key = $Key; is_private = $true }
    Invoke-Bitbucket -Method POST -Path "/workspaces/$Workspace/projects" -Body $body | Out-Null
}

# ------------------------------------------------------------------------------
Assert-Env   # every command needs the workspace + credentials

switch ($Command.ToLower()) {

    "test" {
        # Identity is nice-to-have; the pipeline itself never needs read:account.
        $me = Invoke-Bitbucket -Method GET -Path "/user" -AllowForbidden
        if ($me) {
            Write-Host "OK - authenticated as $($me.display_name) (@$($me.username))"
        }
        else {
            Write-Host "OK - credentials accepted (identity check skipped: token lacks the optional read:account scope)"
        }
        # These are the scopes the factory actually depends on - hard-fail if absent.
        $ws = Invoke-Bitbucket -Method GET -Path "/workspaces/$Workspace"
        Invoke-Bitbucket -Method GET -Path "/repositories/${Workspace}?pagelen=1" | Out-Null
        Write-Host "Workspace: $($ws.slug) ($($ws.name)) - repository access confirmed"
    }

    "project-exists" {
        if (Test-BbProjectExists $Args[0].ToUpper()) { Write-Host "true" } else { Write-Host "false" }
    }

    "create-project" {
        $name = $Args[0]
        $key  = if ($Args[1]) { $Args[1].ToUpper() } else { New-BbProjectKey $name }
        New-BbProject $name $key
        Write-Host $key
    }

    "ensure-project" {
        # Idempotent: safe to re-run on resume / later backlog additions. Prints the key either way.
        $name = $Args[0]
        $key  = if ($Args[1]) { $Args[1].ToUpper() } else { New-BbProjectKey $name }
        if (Test-BbProjectExists $key) {
            Write-Host "EXISTS $key"
        } else {
            New-BbProject $name $key
            Write-Host "CREATED $key"
        }
        Write-Host $key
    }

    "repo-exists" {
        $slug = Get-Slug $Args[0]
        if (Test-RepoExists $slug) { Write-Host "true" } else { Write-Host "false" }
    }

    "create-repo" {
        $slug = Get-Slug $Args[0]
        New-Repo $slug $Args[1]
        Write-Host (Get-CloneUrl $slug)
    }

    "ensure-repo" {
        $slug = Get-Slug $Args[0]
        if (Test-RepoExists $slug) {
            Write-Host "exists: $(Get-CloneUrl $slug)"
        }
        else {
            New-Repo $slug $Args[1]
            Write-Host "created: $(Get-CloneUrl $slug)"
        }
    }

    "enable-pipelines" {
        $slug = Get-Slug $Args[0]
        Invoke-Bitbucket -Method PUT -Path "/repositories/$Workspace/$slug/pipelines_config" -Body @{ enabled = $true } | Out-Null
        Write-Host "OK - Pipelines enabled for $Workspace/$slug"
    }

    "push" {
        $path = $Args[0]
        $slug = Get-Slug $Args[1]
        $branch = $Args[2]

        if (-not (Test-Path (Join-Path $path ".git"))) {
            Write-Error "'$path' is not a git repository. The factory initializes one in Phase 4 - run the pipeline first."
            exit 1
        }

        # Refuse to push an empty repo (git errors are cryptic here).
        # --quiet keeps git off stderr: redirecting a native exe's stderr under
        # ErrorActionPreference=Stop turns it into a terminating error in PS 5.1.
        $null = git -C $path rev-parse --verify --quiet HEAD
        if ($LASTEXITCODE -ne 0) {
            Write-Error "'$path' has no commits yet - nothing to push."
            exit 1
        }

        if (-not $branch) {
            $branch = (git -C $path branch --show-current)
            if (-not $branch) { $branch = "master" }
        }

        # Create the repo if it doesn't exist yet.
        if (Test-RepoExists $slug) {
            Write-Host "Repo exists: $(Get-WebUrl $slug)"
        }
        else {
            New-Repo $slug $Args[3]
            Write-Host "Repo created: $(Get-WebUrl $slug)"
        }

        # Point origin at Bitbucket (idempotent).
        $cloneUrl = Get-CloneUrl $slug
        $remotes  = @(git -C $path remote)
        if ($remotes -contains "origin") {
            git -C $path remote set-url origin $cloneUrl
        }
        else {
            git -C $path remote add origin $cloneUrl
        }

        # Push with an in-process auth header: the secret never appears in the
        # command line, the audit log, or .git/config.
        $auth = "Authorization: Basic $(Get-GitAuthValue)"
        git -C $path -c http.extraHeader="$auth" push -u origin $branch
        if ($LASTEXITCODE -ne 0) {
            Write-Error "git push failed (exit $LASTEXITCODE). Check the branch name and that your credential has repository write permission."
            exit 1
        }
        Write-Host "Pushed '$branch' -> $(Get-WebUrl $slug)"
    }

    "repo-url" {
        $slug = Get-Slug $Args[0]
        Write-Host (Get-WebUrl $slug)
    }

    # ----- Pull requests (PR-based review flow) --------------------------------
    # The factory raises a PR per slice branch, the reviewer reviews the PR diff
    # (never the working tree), and the orchestrator approves+merges on APPROVED
    # or declines with the reviewer's remark on CHANGES_REQUESTED. All PR ops
    # need the token's `pullrequest` (read+write) scope.

    "create-pr" {
        # create-pr <slug> <sourceBranch> <destBranch> <title> [description]
        $slug   = Get-Slug $Args[0]
        $source = $Args[1]
        $dest   = if ($Args[2]) { $Args[2] } else { "master" }
        $title  = $Args[3]
        $desc   = $Args[4]
        if (-not $source -or -not $title) {
            Write-Error "Usage: create-pr <slug> <sourceBranch> <destBranch> <title> [description]"
            exit 1
        }
        # Reuse an already-open PR for this source->dest (idempotent on resume).
        $q = [uri]::EscapeDataString("state=`"OPEN`" AND source.branch.name=`"$source`" AND destination.branch.name=`"$dest`"")
        $existing = Invoke-Bitbucket -Method GET -Path "/repositories/$Workspace/$slug/pullrequests?q=$q"
        if ($existing.values -and $existing.values.Count -gt 0) {
            $pr = $existing.values[0]
            Write-Host "EXISTS"
            Write-Host "PR $($pr.id) $($pr.links.html.href)"
        }
        else {
            $body = @{
                title              = $title
                source             = @{ branch = @{ name = $source } }
                destination        = @{ branch = @{ name = $dest } }
                close_source_branch = $true
            }
            if ($desc) { $body.description = $desc }
            $pr = Invoke-Bitbucket -Method POST -Path "/repositories/$Workspace/$slug/pullrequests" -Body $body
            Write-Host "CREATED"
            Write-Host "PR $($pr.id) $($pr.links.html.href)"
        }
    }

    "pr-for-branch" {
        # pr-for-branch <slug> <sourceBranch> -> prints the open PR id (or NONE)
        $slug   = Get-Slug $Args[0]
        $source = $Args[1]
        $q = [uri]::EscapeDataString("state=`"OPEN`" AND source.branch.name=`"$source`"")
        $res = Invoke-Bitbucket -Method GET -Path "/repositories/$Workspace/$slug/pullrequests?q=$q"
        if ($res.values -and $res.values.Count -gt 0) { Write-Host $res.values[0].id } else { Write-Host "NONE" }
    }

    "pr-info" {
        # pr-info <slug> <prId> -> "STATE <state> <url>"
        $slug = Get-Slug $Args[0]
        $pr   = Invoke-Bitbucket -Method GET -Path "/repositories/$Workspace/$slug/pullrequests/$($Args[1])"
        Write-Host "STATE $($pr.state) $($pr.links.html.href)"
    }

    "update-pr" {
        # update-pr <slug> <prId> <description | @file> [title]
        # Replaces the description, and the title when one is given. A leading '@'
        # reads the description from a UTF-8 file - the reliable way to pass
        # multi-line markdown, which does not survive a command line intact.
        $slug = Get-Slug $Args[0]
        $prId = $Args[1]
        $desc = $Args[2]
        if (-not $prId -or -not $desc) {
            Write-Error "Usage: update-pr <slug> <prId> <description | @file> [title]"
            exit 1
        }
        if ($desc.StartsWith("@")) {
            $file = $desc.Substring(1)
            if (-not (Test-Path -LiteralPath $file)) { Write-Error "Description file not found: $file"; exit 1 }
            $desc = [System.IO.File]::ReadAllText((Resolve-Path -LiteralPath $file).Path, [System.Text.Encoding]::UTF8)
        }
        $path = "/repositories/$Workspace/$slug/pullrequests/$prId"
        $pr = Invoke-Bitbucket -Method GET -Path $path
        # An update replaces the PR's editable fields, so resend what is not changing:
        # Bitbucket rejects an update with no title, and drops reviewers left out of it.
        $body = @{
            title               = if ($Args[3]) { $Args[3] } else { $pr.title }
            description         = $desc
            reviewers           = @($pr.reviewers | Where-Object { $_ } | ForEach-Object { @{ uuid = $_.uuid } })
            close_source_branch = [bool]$pr.close_source_branch
        }
        $res = Invoke-Bitbucket -Method PUT -Path $path -Body $body
        # Compare what Bitbucket stored with what was sent (line endings aside), so
        # an encoding problem is reported here instead of discovered on the page.
        $norm = { param($s) ("$s" -replace "`r`n", "`n").Trim() }
        if ((& $norm $res.description) -cne (& $norm $desc)) {
            Write-Warning "PR $prId was updated, but the stored description differs from what was sent - check it on the page."
        }
        Write-Host "OK - updated PR $prId ($("$($res.description)".Length) chars) $($pr.links.html.href)"
    }

    "pr-diff" {
        # pr-diff <slug> <prId> -> raw unified diff on stdout (what the reviewer
        # reviews). Returned as text/plain, not JSON, so it bypasses Invoke-Bitbucket.
        #
        # Bitbucket 302s this endpoint to a signed URL on a DIFFERENT host, and
        # Invoke-RestMethod drops the Authorization header across that hop (deliberate
        # anti-credential-leak behaviour). The unauthenticated retry then returns
        # Bitbucket's misleading "You may not have access to this repository or it no
        # longer exists" - which reads as a permissions problem and is not one. So do
        # NOT auto-follow: catch the redirect and re-issue it WITH auth.
        $slug = Get-Slug $Args[0]
        $uri  = "$ApiRoot/repositories/$Workspace/$slug/pullrequests/$($Args[1])/diff"
        $h    = @{ Authorization = "Basic $(Get-AuthValue)" }
        # Invoke-WebRequest cannot do this: with -MaximumRedirection 0 it THROWS on the
        # 3xx and surfaces no usable Location, and with redirects enabled it silently
        # drops the auth header. HttpWebRequest lets us see the redirect and re-issue it
        # ourselves, which is the only way to get the diff bytes out.
        $authValue = "Basic $(Get-AuthValue)"
        $req = [System.Net.HttpWebRequest]::Create($uri)
        $req.Method = "GET"
        $req.AllowAutoRedirect = $false
        $req.Headers.Add("Authorization", $authValue)
        try { $resp = $req.GetResponse() } catch [System.Net.WebException] { $resp = $_.Exception.Response }
        if (-not $resp) { Write-Error "pr-diff: no response from $uri"; exit 1 }

        $code = [int]$resp.StatusCode
        if ($code -ge 300 -and $code -lt 400) {
            $loc = $resp.Headers["Location"]
            $resp.Close()
            if (-not $loc) { Write-Error "pr-diff: got $code with no Location header"; exit 1 }
            $req2 = [System.Net.HttpWebRequest]::Create($loc)
            $req2.Method = "GET"
            $req2.AllowAutoRedirect = $true
            # The redirect target is pre-signed; send auth anyway for the same-host case,
            # and fall back to an unauthenticated fetch if the signed URL rejects it.
            try {
                $req2.Headers.Add("Authorization", $authValue)
                $resp = $req2.GetResponse()
            } catch [System.Net.WebException] {
                $req3 = [System.Net.HttpWebRequest]::Create($loc)
                $req3.Method = "GET"
                $req3.AllowAutoRedirect = $true
                $resp = $req3.GetResponse()
            }
        } elseif ($code -ge 400) {
            $resp.Close()
            Write-Error "pr-diff: HTTP $code for $uri"
            exit 1
        }

        $reader = New-Object System.IO.StreamReader($resp.GetResponseStream())
        try { $reader.ReadToEnd() } finally { $reader.Close(); $resp.Close() }
    }

    "comment-pr" {
        # comment-pr <slug> <prId> <text>  (posts the reviewer's remark)
        $slug = Get-Slug $Args[0]
        $body = @{ content = @{ raw = $Args[2] } }
        Invoke-Bitbucket -Method POST -Path "/repositories/$Workspace/$slug/pullrequests/$($Args[1])/comments" -Body $body | Out-Null
        Write-Host "OK - commented on PR $($Args[1])"
    }

    "approve-pr" {
        # approve-pr <slug> <prId>
        $slug = Get-Slug $Args[0]
        Invoke-Bitbucket -Method POST -Path "/repositories/$Workspace/$slug/pullrequests/$($Args[1])/approve" | Out-Null
        Write-Host "OK - approved PR $($Args[1])"
    }

    "decline-pr" {
        # decline-pr <slug> <prId> [reason]
        $slug = Get-Slug $Args[0]
        $body = if ($Args[2]) { @{ reason = $Args[2] } } else { $null }
        Invoke-Bitbucket -Method POST -Path "/repositories/$Workspace/$slug/pullrequests/$($Args[1])/decline" -Body $body | Out-Null
        Write-Host "OK - declined PR $($Args[1])"
    }

    "merge-pr" {
        # merge-pr <slug> <prId> [strategy]  strategy = merge_commit|squash|fast_forward
        $slug     = Get-Slug $Args[0]
        $strategy = if ($Args[2]) { $Args[2] } else { "merge_commit" }
        $body = @{ merge_strategy = $strategy; close_source_branch = $true }
        $pr = Invoke-Bitbucket -Method POST -Path "/repositories/$Workspace/$slug/pullrequests/$($Args[1])/merge" -Body $body
        Write-Host "OK - merged PR $($Args[1]) ($strategy) -> $($pr.destination.branch.name)"
    }

    default {
        Write-Error "Unknown command: $Command. Run with 'test' or see .claude/bitbucket/README.md for the command list."
        exit 1
    }
}
