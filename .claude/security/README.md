# Factory Security Stack

Zero-cost, open-source security scanning wired into the `/factory` pipeline —
covering proprietary code safety **and** open-source license compliance.

```
[ Code generated (Phase 4a–4d) ]
        |
        ├──> 1. Gitleaks   — secrets in working tree + git history (+ pre-commit hook)
        ├──> 2. Semgrep    — SAST on the first-party code the builders wrote
        ├──> 3. Trivy      — open-source dependency CVEs + license compliance
        |
[ App started locally ("staging") ]
        |
        └──> 4. OWASP ZAP  — DAST: spider + passive scan of the live app
```

All scans run through **one client**: `.claude/security/scan.ps1` (same pattern
as `.claude/jira/jira.ps1`). Nothing else invokes the scanners directly.

## Quick start

```powershell
# see what's installed / missing
powershell -ExecutionPolicy Bypass -File .claude/security/scan.ps1 test

# full scan of a generated project (DAST only if the app is running)
powershell -File .claude/security/scan.ps1 all output/my-project http://localhost:3000
```

Results land in `output/{project}/.factory/security/`:
raw JSON per tool + a consolidated `security-report.md`.

The `all` command exits **1** when findings at gated severities exist
(default `CRITICAL,HIGH`; override with `$env:SECURITY_FAIL_ON = "CRITICAL"`).

## Installing the tools (Windows)

| Tool | Install | Notes |
|---|---|---|
| Gitleaks | `winget install Gitleaks.Gitleaks` | single binary |
| Trivy | `winget install AquaSecurity.Trivy` | downloads its vuln DB on first run (needs network) |
| Semgrep | `pip install semgrep` | needs real Python (`winget install Python.Python.3.12`); Windows support is beta — if it misbehaves, run via WSL or skip |
| OWASP ZAP | `winget install ZAP.ZAP` | needs **Java 17+**: `winget install EclipseAdoptium.Temurin.21.JRE`; headless via the Automation Framework |

Missing tools are **skipped, never fatal** — `scan.ps1 all` reports them as
SKIPPED and gates only on what actually ran.

## Commands

```
test                  Report which scanners are installed / missing
secrets <path>        Gitleaks scan (git history + working tree)
sast <path>           Semgrep static analysis
deps <path>           Trivy dependency CVEs + license compliance + misconfig
dast <url> <path>     ZAP baseline scan of a RUNNING app (start it first)
install-hook <path>   Gitleaks pre-commit hook → blocks accidental secret commits
all <path> [url]      Everything available + consolidated report + VERDICT
```

## Severity model

- Gitleaks: any secret = **HIGH** (a leaked credential is never "low").
- Semgrep: ERROR → HIGH, WARNING → MEDIUM, INFO → LOW.
- Trivy / ZAP: native severities used as-is (ZAP risk 3/2/1/0 → HIGH/MEDIUM/LOW/INFO).
- The pipeline's fix loop is triggered by CRITICAL/HIGH only; MEDIUM/LOW are
  reported in `security-report.md` for human review.

## Do we need FOSSA?

**No — not for this pipeline.** The question FOSSA answers ("which open-source
licenses am I pulling in, and do any conflict with how I ship?") is already
covered here by **Trivy's license scanner** (`--scanners license`), which
classifies every dependency's license (forbidden / restricted / notice / etc.)
at zero cost, offline, with no code leaving the machine.

FOSSA becomes worth it only when you have needs this factory doesn't:
- a **legal/compliance team** that needs policy workflows, approvals, and audit trails
- **contractual obligations** to produce attribution notices / SBOM reports for customers
- deep **transitive dependency graph attribution** across many commercial products
- note: FOSSA is SaaS — your dependency manifest (and optionally code) is uploaded
  to their cloud, which cuts against the "local, zero-cost" goal of this stack.

If that day comes, FOSSA slots in *alongside* this stack (it replaces only the
license half of Trivy — Gitleaks/Semgrep/ZAP cover things FOSSA doesn't do at all).
