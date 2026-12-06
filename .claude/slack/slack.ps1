# =====================================================================
# Factory Slack client - human-in-the-loop notifications and decisions.
# =====================================================================
# Usage:
#   slack.ps1 test
#       Verify the bot token, channel access, and reply-reading scope.
#
#   slack.ps1 notify "<text>" [-Title t] [-Context c] [-Level info|good|warn|error]
#                             [-Links "Label=url;..."] [-Mention]
#       Fire-and-forget message. NEVER gates a run: on any failure it prints a
#       WARN line and exits 0.
#
#   slack.ps1 ask "<question>" [-Title t] [-Context c] [-Options "yes | no"]
#                              [-Links "Label=url;..."] [-TimeoutSec 540]
#                              [-PollSec 15] [-Mention]
#       Post the question, then POLL its thread for the first human reply.
#       Prints exactly one sentinel as its LAST line:
#           REPLY: <the human's reply text>
#           TIMEOUT           (nobody replied within -TimeoutSec)
#           UNAVAILABLE       (Slack not configured or unreachable)
#       Exit code is 0 in all three cases - the caller decides. TIMEOUT and
#       UNAVAILABLE both mean "fall back to asking in the terminal".
#       It also prints "THREAD: <channel> <ts>" BEFORE it starts polling.
#
#   slack.ps1 wait -Thread <ts> [-Channel <id>] [-TimeoutSec 540] [-PollSec 15]
#       RESUME waiting on a thread `ask` already posted, without posting again.
#       Same three sentinels. Use this for gates that may take longer than one
#       invocation: agent shell calls are capped around 600s, so a 1-hour gate
#       is `ask -TimeoutSec 540` once, then `wait` in further rounds using the
#       ts from the THREAD line. Re-running `ask` would spam the channel.
#
#   slack.ps1 url             Print the channel URL.
#
# Config (.claude/slack/config.local.ps1, gitignored):
#   SLACK_BOT_TOKEN    xoxb-... bot token
#   SLACK_CHANNEL      channel ID (C...) strongly preferred, or #name
#   SLACK_MENTION      optional, e.g. "<@U01ABCDEF>" - used by -Mention
#   SLACK_TEAM_DOMAIN  optional, e.g. "myworkspace" - makes `url` a real link
#
# Required bot scopes: chat:write, plus channels:history (public channel) or
# groups:history (private channel) so `ask` can read your reply.
#
# Rules: ASCII only; every Slack API call goes through this script.
# =====================================================================

param(
    [Parameter(Mandatory = $true, Position = 0)][string]$Command,
    [Parameter(Position = 1)][string]$Text,
    [string]$Title,
    [string]$Context,
    [string]$Level = "info",
    [string]$Links,
    [string]$Options,
    [string]$Channel,
    [string]$Thread,
    [int]$TimeoutSec = 540,
    [int]$PollSec = 15,
    [switch]$Mention
)

$ErrorActionPreference = "Stop"
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }

$localConfig = Join-Path $PSScriptRoot "config.local.ps1"
if (Test-Path $localConfig) { . $localConfig }

$script:ApiBase = "https://slack.com/api"

function Get-TargetChannel {
    if ($Channel) { return $Channel }
    return $env:SLACK_CHANNEL
}

function Test-Configured {
    if ($env:SLACK_BOT_TOKEN -and (Get-TargetChannel)) { return $true }
    return $false
}

function Assert-Env {
    if (-not (Test-Configured)) {
        Write-Error "SLACK_BOT_TOKEN / SLACK_CHANNEL not set. Copy config.local.ps1.example to config.local.ps1 and fill in (see README.md)."
        exit 1
    }
}

# All Slack Web API calls funnel through here. Slack returns HTTP 200 even for
# logical failures, so ok=false must be checked explicitly.
function Invoke-Slack([string]$Method, [hashtable]$Body, [string]$Verb = "POST") {
    $headers = @{ Authorization = "Bearer $($env:SLACK_BOT_TOKEN)" }
    if ($Verb -eq "GET") {
        $pairs = @()
        foreach ($k in $Body.Keys) { $pairs += "$k=$([uri]::EscapeDataString([string]$Body[$k]))" }
        $uri = "$script:ApiBase/$Method"
        if ($pairs.Count -gt 0) { $uri = $uri + "?" + ($pairs -join "&") }
        $resp = Invoke-RestMethod -Uri $uri -Headers $headers -Method GET
    } else {
        $headers["Content-Type"] = "application/json; charset=utf-8"
        $json = $Body | ConvertTo-Json -Depth 12 -Compress
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
        $resp = Invoke-RestMethod -Uri "$script:ApiBase/$Method" -Headers $headers -Method POST -Body $bytes
    }
    if (-not $resp.ok) { throw "Slack API $Method failed: $($resp.error)" }
    return $resp
}

function Get-LevelEmoji([string]$L) {
    switch ($L.ToLower()) {
        "good"  { return ":white_check_mark:" }
        "warn"  { return ":warning:" }
        "error" { return ":rotating_light:" }
        default { return ":robot_face:" }
    }
}

# "Label=url;Label2=url2" -> "<url|Label>  |  <url2|Label2>".
# Empty or MISSING urls are dropped so a dead link is never posted - same rule
# as jira.ps1 -Refs.
function Format-Links([string]$Spec) {
    if (-not $Spec) { return "" }
    $out = @()
    foreach ($pair in ($Spec -split ";")) {
        if (-not $pair.Trim()) { continue }
        $kv = $pair -split "=", 2
        if ($kv.Count -ne 2) { continue }
        $label = $kv[0].Trim()
        $url = $kv[1].Trim()
        if (-not $url -or $url -eq "MISSING") { continue }
        $out += "<$url|$label>"
    }
    return ($out -join "  |  ")
}

function Build-Blocks([string]$Body, [string]$HeadTitle, [string]$Ctx, [string]$Lvl, [string]$LinkSpec, [string]$Opts, [bool]$DoMention) {
    $blocks = @()
    $emoji = Get-LevelEmoji $Lvl

    $head = $HeadTitle
    if (-not $head) { $head = "Software Factory" }
    $blocks += @{ type = "header"; text = @{ type = "plain_text"; text = $head; emoji = $true } }

    if ($Ctx) {
        $blocks += @{ type = "context"; elements = @(@{ type = "mrkdwn"; text = "$emoji  $Ctx" }) }
    }

    $bodyText = $Body
    if ($DoMention -and $env:SLACK_MENTION) { $bodyText = "$($env:SLACK_MENTION) $bodyText" }
    $blocks += @{ type = "section"; text = @{ type = "mrkdwn"; text = $bodyText } }

    $linkLine = Format-Links $LinkSpec
    if ($linkLine) {
        $blocks += @{ type = "section"; text = @{ type = "mrkdwn"; text = $linkLine } }
    }

    if ($Opts) {
        $blocks += @{ type = "context"; elements = @(@{ type = "mrkdwn"; text = "*Reply here (thread or channel) with:* $Opts" }) }
    }

    return $blocks
}

function Send-Message([string]$Body, [string]$HeadTitle, [string]$Ctx, [string]$Lvl, [string]$LinkSpec, [string]$Opts, [bool]$DoMention) {
    $blocks = Build-Blocks $Body $HeadTitle $Ctx $Lvl $LinkSpec $Opts $DoMention
    # `text` is the fallback shown in the sidebar, notifications and on mobile.
    $payload = @{
        channel = (Get-TargetChannel)
        text    = $Body
        blocks  = $blocks
    }
    return Invoke-Slack "chat.postMessage" $payload
}

# Polls one thread for the first genuine human reply. Shared by `ask` and `wait`
# so a long wait can be RESUMED without re-posting the question (callers are
# capped at ~600s per invocation, so 1-hour gates must poll in several rounds).
# True only for a genuine human answer: not the question itself, not this bot,
# not another bot, not join/leave system noise, and not empty.
function Test-HumanReply($M, [string]$ParentTs, [string]$BotUserId) {
    if ($M.ts -eq $ParentTs) { return $false }
    if ($M.bot_id) { return $false }
    if ($M.user -and $M.user -eq $BotUserId) { return $false }
    if ($M.subtype) { return $false }
    if (-not "$($M.text)".Trim()) { return $false }
    return $true
}

# Polls for the first genuine human answer. Shared by `ask` and `wait` so a long
# wait can be RESUMED without re-posting (callers are capped at ~600s, so 1-hour
# gates poll in several rounds).
#
# Looks in BOTH places, because insisting on a threaded reply is a usability trap
# people fall into constantly - they read the question and just type in the
# channel:
#   1. the question's THREAD (conversations.replies), and
#   2. TOP-LEVEL channel messages posted AFTER the question (conversations.history
#      with oldest=ParentTs), so a plain channel reply counts too.
# Anything older than the question is ignored, so a stale "yes" from earlier in
# the channel can never be mistaken for an answer to THIS question.
function Poll-Thread([string]$Chan, [string]$ParentTs, [string]$BotUserId, [int]$Seconds, [int]$Every) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds $Every

        try {
            $thread = Invoke-Slack "conversations.replies" @{ channel = $Chan; ts = $ParentTs; limit = 50 } "GET"
        } catch {
            Write-Host "WARN - could not read thread: $($_.Exception.Message)"
            Write-Host "UNAVAILABLE"
            exit 0
        }
        foreach ($m in $thread.messages) {
            if (Test-HumanReply $m $ParentTs $BotUserId) {
                Write-Host "REPLY: $("$($m.text)".Trim())"
                exit 0
            }
        }

        # Fallback: a top-level channel message posted after the question.
        try {
            $hist = Invoke-Slack "conversations.history" @{ channel = $Chan; oldest = $ParentTs; limit = 20 } "GET"
        } catch {
            $hist = $null   # history scope may be absent; thread polling still works.
        }
        if ($hist) {
            # history returns newest-first; walk oldest-first so the FIRST thing
            # said after the question wins, matching thread behaviour.
            $ordered = @($hist.messages) | Sort-Object { [double]$_.ts }
            foreach ($m in $ordered) {
                if ([double]$m.ts -le [double]$ParentTs) { continue }
                if (Test-HumanReply $m $ParentTs $BotUserId) {
                    Write-Host "REPLY: $("$($m.text)".Trim())"
                    exit 0
                }
            }
        }
    }
    Write-Host "No reply within $Seconds s."
    Write-Host "TIMEOUT"
    exit 0
}

switch ($Command.ToLower()) {

    "test" {
        Assert-Env
        $auth = Invoke-Slack "auth.test" @{} "GET"
        Write-Host "OK - authenticated as $($auth.user) in workspace $($auth.team)"
        $sent = Send-Message "Factory Slack integration connected." "Software Factory" "connection test" "good" "" "" $false
        Write-Host "OK - posted to channel $($sent.channel)"
        # `ask` needs a history scope; prove it now rather than at the first gate.
        try {
            Invoke-Slack "conversations.replies" @{ channel = $sent.channel; ts = $sent.ts; limit = 1 } "GET" | Out-Null
            Write-Host "OK - can read replies (ask/approve from Slack will work)"
        } catch {
            Write-Host "WARN - cannot read replies: $($_.Exception.Message)"
            Write-Host "WARN - add channels:history (or groups:history if the channel is private), reinstall the app, and re-run. notify still works without it."
        }
    }

    "notify" {
        if (-not $Text) { Write-Error "Usage: notify <text> [-Title t] [-Context c] [-Level info|good|warn|error] [-Links L=url;..] [-Mention]"; exit 1 }
        # Never gates a run - warn and exit 0 on any failure.
        if (-not (Test-Configured)) { Write-Host "WARN - Slack not configured; skipping notify."; exit 0 }
        try {
            $sent = Send-Message $Text $Title $Context $Level $Links $Options ([bool]$Mention)
            Write-Host "Notified: $($sent.channel) ts=$($sent.ts)"
        } catch {
            Write-Host "WARN - Slack notify failed: $($_.Exception.Message)"
        }
        exit 0
    }

    "ask" {
        if (-not $Text) { Write-Error "Usage: ask <question> [-Options 'yes | no'] [-TimeoutSec 1800] [-PollSec 15] [-Links L=url;..] [-Mention]"; exit 1 }
        if (-not (Test-Configured)) { Write-Host "Slack not configured."; Write-Host "UNAVAILABLE"; exit 0 }

        try {
            $auth = Invoke-Slack "auth.test" @{} "GET"
            $botUserId = $auth.user_id
            if (-not $Options) { $Options = "your decision (free text is fine)" }
            $sent = Send-Message $Text $Title $Context "warn" $Links $Options ([bool]$Mention)
        } catch {
            Write-Host "WARN - could not post question: $($_.Exception.Message)"
            Write-Host "UNAVAILABLE"
            exit 0
        }

        $chan = $sent.channel
        $parentTs = $sent.ts
        # Printed BEFORE polling so a caller killed by its own timeout can still
        # resume with `wait` instead of re-posting the question.
        Write-Host "THREAD: $chan $parentTs"
        Write-Host "Asked in $chan (thread $parentTs); waiting up to $TimeoutSec s for a reply..."
        Poll-Thread $chan $parentTs $botUserId $TimeoutSec $PollSec
    }

    "wait" {
        # Resume waiting on a thread `ask` already posted - no duplicate message.
        if (-not $Thread) { Write-Error "Usage: wait -Thread <ts> [-Channel <id>] [-TimeoutSec 540] [-PollSec 15]"; exit 1 }
        if (-not (Test-Configured)) { Write-Host "Slack not configured."; Write-Host "UNAVAILABLE"; exit 0 }
        try {
            $auth = Invoke-Slack "auth.test" @{} "GET"
        } catch {
            Write-Host "WARN - Slack unreachable: $($_.Exception.Message)"
            Write-Host "UNAVAILABLE"
            exit 0
        }
        $chan = Get-TargetChannel
        Write-Host "Resuming wait on $chan thread $Thread for up to $TimeoutSec s..."
        Poll-Thread $chan $Thread $auth.user_id $TimeoutSec $PollSec
    }

    "peek" {
        # Diagnostic only - never used by the pipeline. Lists recent channel
        # messages with their thread reply counts, which is how you tell the
        # difference between "they never replied" and the classic footgun
        # "they replied in the CHANNEL instead of in the question's THREAD"
        # (only threaded replies are visible to `ask`/`wait`).
        Assert-Env
        $h = Invoke-Slack "conversations.history" @{ channel = (Get-TargetChannel); limit = 10 } "GET"
        foreach ($m in $h.messages) {
            if ($m.bot_id) { $who = "BOT " } else { $who = "HUMAN" }
            if ($m.reply_count) { $replies = "thread:$($m.reply_count)" } else { $replies = "thread:0 " }
            $txt = ("$($m.text)" -replace "\s+", " ").Trim()
            if ($txt.Length -gt 64) { $txt = $txt.Substring(0, 64) + "..." }
            Write-Host "$who $replies ts=$($m.ts)  $txt"
        }
        Write-Host "---"
        Write-Host "HUMAN messages with thread:0 are TOP-LEVEL channel posts - `ask` cannot see those."
    }

    "url" {
        $c = Get-TargetChannel
        if ($env:SLACK_TEAM_DOMAIN -and $c) {
            Write-Host "https://$($env:SLACK_TEAM_DOMAIN).slack.com/archives/$c"
        } elseif ($c) {
            Write-Host "slack://channel?id=$c"
        } else {
            Write-Host "MISSING"
        }
    }

    default {
        Write-Error "Unknown command '$Command'. Commands: test, notify, ask, wait, peek, url. See README.md."
        exit 1
    }
}
