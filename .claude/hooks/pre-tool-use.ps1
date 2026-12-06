# Factory Safety Gate - Pre-Tool-Use Hook
# Runs before every Write/Edit/Bash/PowerShell tool call during a factory session.
# Logs all tool inputs to factory-audit.log for traceability.
# Exit 0 = allow, Exit 2 = block.

$timestamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"

# Read tool input from stdin (Claude Code passes JSON)
$inputJson = $null
try {
    $inputJson = $input | ConvertFrom-Json
} catch {
    # If stdin isn't valid JSON, allow the call and exit
    exit 0
}

$toolName  = $inputJson.tool_name
$toolInput = $inputJson.tool_input | ConvertTo-Json -Compress

# Log to audit file
$logLine = "$timestamp | TOOL: $toolName | INPUT: $toolInput"
$logPath = Join-Path $PSScriptRoot "..\..\factory-audit.log"

try {
    Add-Content -Path $logPath -Value $logLine -Encoding UTF8
} catch {
    # If logging fails, still allow the tool call
}

function Deny([string]$reason) {
    Write-Output "BLOCKED by factory safety gate: $reason. If this is genuinely intended, run it yourself outside the agent."
    exit 2
}

# --- Guardrail 1: protect factory config from Write/Edit -----------------------
# (.claude/feedback/ is the sanctioned channel for approved retro feedback.)
$writeTools = @("Write", "Edit")
if ($writeTools -contains $toolName) {
    $filePath = $inputJson.tool_input.file_path
    if ($filePath) {
        $normalizedPath = $filePath -replace "\\", "/"
        if ($normalizedPath -match "/\.claude/" -and $normalizedPath -notmatch "/\.claude/feedback/") {
            Deny "cannot modify factory configuration files during a factory run"
        }
    }
}

# --- Guardrail 2: block destructive / irreversible shell commands --------------
# Applies to Bash and PowerShell. Intentionally NARROW: only catastrophic or
# history/hook-bypassing commands are blocked - routine scoped deletes (e.g.
# rm -rf output/<project>, kubectl delete ns <project>-<env>) still pass.
$shellTools = @("Bash", "PowerShell")
if ($shellTools -contains $toolName) {
    $cmd = $inputJson.tool_input.command
    if ($cmd) {
        $rules = @(
            # git: force push / history rewrite
            @{ p = 'git\s+push\b[^\r\n]*(--force\b|--force-with-lease\b|(^|\s)-f(\s|$))'; r = 'git force-push rewrites remote history' },
            @{ p = 'git\s+push\b[^\r\n]*--mirror\b';                                       r = 'git push --mirror can delete remote refs' },
            # git: bypassing hooks / signing (gitleaks secret scan lives in the hook)
            @{ p = 'git\b[^\r\n]*--no-verify\b';                                           r = 'git --no-verify bypasses the pre-commit hooks (secret scan)' },
            @{ p = 'git\s+commit\b[^\r\n|;&]*(^|\s)-n(\s|$)';                              r = 'git commit -n bypasses the pre-commit hooks' },
            @{ p = 'git\b[^\r\n]*--no-gpg-sign\b';                                         r = 'git --no-gpg-sign bypasses commit signing' },
            # catastrophic recursive delete of a root / home / drive-root
            @{ p = 'rm\s+-[a-z]*r[a-z]*f[a-z]*\s+(-[a-z]+\s+)*(/|~|/\*|\$HOME)(\s|$)';     r = 'recursive force delete of a root/home path' },
            @{ p = 'rm\s+-[a-z]*[rf][a-z]*[rf][a-z]*\b[^\r\n]*[A-Za-z]:[\\/]+(["'']|\s|$)'; r = 'recursive force delete of a drive root' },
            # delete of the factory itself / its config / its git history
            @{ p = 'rm\s+-[a-z]*[rf][a-z]*[rf][a-z]*\b[^\r\n]*(\.claude(/|\b)|[Dd]esktop[\\/]+factory(["''\s/]|$))'; r = 'delete of the factory tree or .claude' },
            @{ p = 'Remove-Item\b[^\r\n]*-Recurse\b[^\r\n]*(\.claude|[Dd]esktop[\\/]+factory|[A-Za-z]:[\\/]+["'']|\$HOME|~)'; r = 'recursive delete of factory / .claude / drive root' },
            # disk / device destruction
            @{ p = '\bmkfs\b|\bwipefs\b|\bdd\b[^\r\n]*\bof=/dev/|>\s*/dev/(sd|nvme|disk)'; r = 'disk/device write' },
            # fork bomb
            @{ p = ':\s*\(\s*\)\s*\{\s*:\s*\|\s*:?\s*&\s*\}\s*;\s*:';                       r = 'fork bomb' },
            # whole-cluster / shared-infra teardown
            @{ p = '\bminikube\s+delete\b';                                               r = 'minikube delete wipes the ENTIRE cluster (all projects)' },
            @{ p = 'kubectl\s+delete\s+(ns|namespace)\b[^\r\n]*(factory-monitoring|factory-flags)\b'; r = 'deletes a SHARED factory-infra namespace' },
            @{ p = 'kubectl\s+delete\b[^\r\n]*(--all-namespaces|\bnodes?\b|(^|\s)--all(\s|$))'; r = 'mass kubectl delete' },
            # recursive permission change on root
            @{ p = 'chmod\s+-R\b[^\r\n]*\s/(\s|$)|chown\s+-R\b[^\r\n]*\s/(\s|$)';           r = 'recursive permission/owner change on /' },
            # a human's move on a brownfield change request: never made by an agent
            # (brownfield/change.mjs also refuses without a terminal; the Factory Console
            # makes these moves outside any tool call)
            @{ p = 'change\.mjs\W+(authorize|rework|deliver)\b';                      r = 'authorize / rework / deliver on a change request is the human''s move: ask the human to make it in the Factory Console (Change requests) or in their own terminal' },
            @{ p = 'FACTORY_HUMAN_MOVE';                                                    r = 'only the Factory Console may make a move on the human''s behalf' }
        )
        foreach ($rule in $rules) {
            if ($cmd -imatch $rule.p) { Deny $rule.r }
        }
    }
}

# Allow all other tool calls
exit 0
