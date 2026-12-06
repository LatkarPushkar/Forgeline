# Software Factory — Enhancement Suggestions

Proposed additions to the factory, found by scanning the current implementation.
The factory is mature (18 agents, 8 integrations, 4-env promotion,
review/QA/UAT gates, Flyway migrations, feature flags, a learning loop), so
these suggestions target **real gaps**, collected in two review rounds:

- **Round 1 — quality verification gaps:** places where the factory *claims* a
  quality property (accessibility, SEO, performance, monitoring) but never
  machine-verifies it, or where a safety net is missing.
- **Round 2 — operational & self-protection gaps:** weaknesses in the factory's
  *own* tooling and day-to-day operation, almost all evidenced by real incidents
  that happened during the editorial-cms build.

Nothing here is required for the factory to work today; each is a self-contained
addition (a new client script + a pipeline step + agent guidance), matching how
Penpot and the security stack were added.

---

## Priority summary — both rounds

| # | Suggestion | Round | Gap it closes | Value | Effort |
|---|------------|-------|---------------|-------|--------|
| 1 | Accessibility + Lighthouse audit | 1 | AA + SEO NFRs are claimed but never tested | High | ✅ **DONE** |
| 2 | Grafana alerting rules | 1 | App is observable but not monitored | High | Low |
| 3 | Rollback path + last-good-tag | 1 | Forward-only promotion has no recovery | High | Low–Med |
| 4 | Performance / load testing (k6) | 1 | Performance NFRs asserted, never exercised | High | Medium |
| 5 | Code-coverage gate | 1 | "Green tests" doesn't mean "covered" | Med | Low |
| 6 | SBOM + dependency-update automation | 1 | Supply chain is point-in-time only | Med | Medium |
| 7 | Realistic UAT seed data | 1 | PM UAT review sees empty states | Med | Low–Med |
| 8 | Release tagging + CHANGELOG | 1 | No versioned releases | Med | Low |
| 9 | Gitleaks hook on the factory repo itself | 2 | Two real near-miss token leaks | High | ✅ **DONE** |
| 10 | Harden the config-protection hook | 2 | The safety hook is bypassable via shell | High | Low |
| 11 | `jira.ps1 board-state` (one-call board query) | 2 | Wave planning probes issues one by one | High | Low |
| 12 | One-command infrastructure bootstrap | 2 | Post-reboot recovery is manual, multi-step | Med–High | Low |
| 13 | DB backup/restore per environment | 2 | Schema resets destroy data with no option | Med | Low–Med |
| 14 | Concurrent-run lock | 2 | Two sessions on one project would corrupt state | Med | Low |
| 15 | Fix doc drift + stray artifact | 2 | SKILL.md still says "17-agent" (it's 18) | Low | ✅ **DONE** |
| 16 | Agent cost/token telemetry | 2 | No visibility into cost per wave/agent | Med | ✅ **DONE** |

**Status:** #16 was implemented on 2026-07-17: every subagent completion now
pushes an `agent_run` event (agent, stage, slice, model, tokens, tool calls,
duration) and the per-project pipeline dashboard gained an Agent-cost row
(total tokens, run count, tokens-by-agent, run log). Backfilled with 23 real
events from the editorial-cms run — first insight: ~3.8M tokens tracked, with
the sonnet workhorses (developer 1.34M, qa 1.23M) at 68% of spend and ALL opus
judgment agents combined under 0.7M, confirming the model tiering points the
right way. #1 was implemented on 2026-07-17: axe-core scans are now mandatory
in QA specs (WCAG A+AA, zero violations, standard defect protocol) and every
wave gets a Lighthouse audit vs the qa environment via
`.claude/quality/lighthouse.ps1` (see the "Why Accessibility & Lighthouse
Audits" page). Verified live against editorial-cms qa: 0 a11y violations on 4
pages; Lighthouse a11y 98-100, SEO 100, best-practices 96, perf 78-96 — all
budgets PASS. #9 and #15 were implemented on 2026-07-17. The gitleaks pre-commit
hook is live on the factory repo (verified: a staged fake AWS key blocked the
commit; the next real commit scanned clean). SKILL.md now says 18 agents and
describes the current promotion pipeline; the stray nested `.claude` session
artifact was deleted.

**Recommended order for the rest:** 1 + 2 → 11 → 3 → 12 + 10 → then as needed.

---

## Round 1 — quality verification gaps

### Highest value

### 1. Automated accessibility + Lighthouse audit

**The gap.** The ux-designer mandates AA-verified colour contrast and component
states, and the requirements state accessibility + SEO NFRs — but nothing
*verifies* them. QA asserts keyboard/focus by hand in Playwright; there is no
automated accessibility scan and no Lighthouse run anywhere in the pipeline.

**What to add.**
- Integrate **axe-core** into the QA Playwright suite so accessibility
  violations (missing labels, contrast failures, ARIA misuse) become test
  failures — subject to the same red-test-blocks-promotion rule.
- Add a **Lighthouse CI** step per wave against the qa deployment, with budgets
  for Performance / Accessibility / SEO / Best-Practices; a score below budget
  is a gate failure routed to the slice developer.

**Why it fits.** For content-heavy projects (e.g. editorial-cms) SEO is a core
promise that is currently entirely untested. This turns "designed for AA/SEO"
into "verified AA/SEO" using the machinery already in place.

**Shape.** `.claude/quality/lighthouse.ps1` (run + parse + gate) + axe-core
added to the QA agent's toolkit; results stored in
`output/{project}/.factory/quality/` and published to Confluence.

---

### 2. Grafana alerting rules (not just dashboards)

**The gap.** The factory provisions per-project dashboards but **zero alerts** —
the deployed app is *observable* but not *monitored*. No one is notified when it
breaks.

**What to add.** Provision Grafana alert rules per project via `grafana.ps1`:
- 5xx error-rate over threshold
- p95 request latency over budget (`http_request_duration_seconds`)
- pod down / no scrapes (`up == 0`)
- optional: a flag stuck ON in production longer than expected

**Why it fits.** You already emit the canonical metrics (`http_requests_total`,
`http_request_duration_seconds`) and have the dashboards — alerting is the
missing final step that makes the observability investment actionable.

**Shape.** `grafana.ps1 alerts {project}` provisioning a rule group in the
project's folder; a Phase 5 step; documented on the existing "Monitoring and
Observability" Confluence page.

---

### 3. Rollback path + last-good-tag tracking

**The gap.** Promotion is forward-only. Feature flags give a kill-switch for
*flagged* features, but an **unflagged** regression that reaches prod has no
recovery path — you cannot easily put the previous good build back.

**What to add.**
- `cicd.ps1 rollback <project> <env>` that re-promotes the previous known-good
  tag into that environment (a deploy of a prior tag, not a rebuild).
- Record `last_good_tag` per environment in `state.json` whenever a promotion
  passes its gate, so rollback always has a target.

**Why it fits.** Completes the promotion model — you have promote-forward; this
adds promote-back. Cheap insurance for the one failure mode flags don't cover.

---

### 4. Performance / load testing (k6)

**The gap.** NFRs such as "fast public pages for SEO," "~1,000 items," and
"low-to-moderate traffic" are asserted in requirements and never exercised.

**What to add.** A **k6** smoke-load step against the deployed env (public pages
+ key API routes), gated on a latency/error budget, results stored — the same
client-script + gate pattern as the security scanner.

**Why it fits.** Adds NFR verification alongside the existing functional
(Playwright) and security (Gitleaks/Semgrep/Trivy/ZAP) verification, so all
three NFR classes — correctness, security, performance — are checked before
prod.

**Shape.** `.claude/perf/k6.ps1` + a per-wave or pre-prod step; a new
`perf` pipeline event; results on a Confluence "Performance" page.

---

## Strong nice-to-haves

### 5. Code-coverage gate

**The gap.** The test suite runs green, but the *coverage* of that suite is
unknown — a story can pass with a single happy-path test.

**What to add.** Measure coverage (vitest / Playwright coverage), report it, and
add a threshold to the wave gate so "green" also means "adequately covered."
Coverage summary appended to the "Test Run Results" Confluence page.

### 6. SBOM + dependency-update automation

**The gap.** Trivy scans dependency CVEs *at a point in time*; there is no
ongoing supply-chain management. A project shipped clean drifts out of date.

**What to add.**
- Generate a **CycloneDX SBOM** (Syft) at publish, attached to the repo.
- Drop a **Renovate** (or equivalent) config into the generated repo so
  dependency updates are proposed automatically between retro cycles.

### 7. Realistic UAT seed data

**The gap.** The PM's UAT review agent explicitly flags that some features can
only be judged with realistic data — but the seed is minimal (admin + a little
demo content), so UAT often sees empty states.

**What to add.** A demo-data generator (per project, from the spec's models)
that populates the **uat** environment with representative volume, so the PM
judges a populated app, not blank screens.

### 8. Release tagging + CHANGELOG

**The gap.** The factory produces build reports and retrospectives but no
**versioned releases** — no semver tags, no changelog.

**What to add.** A semver git tag per release + a generated `CHANGELOG.md`
assembled from the wave/story/bug history, pushed to Bitbucket alongside the
completion commit.

---

## Round 2 — operational & self-protection gaps

*Background for new readers: the factory is itself a git repository full of
agent instructions, integration scripts, and credentials files. It generates
projects into `output/`, protects its own configuration with a "hook" (a script
that runs before every file operation), and talks to Jira/Grafana/etc. through
small PowerShell client scripts. Round 2 looks at the health of that machinery
itself. Almost every item below was discovered because something actually went
wrong (or nearly went wrong) during the editorial-cms build.*

### 9. Gitleaks pre-commit hook on the factory repo itself

**Plain-language issue.** The factory installs a secret-scanner hook (Gitleaks)
into every project it *generates*, so nobody can accidentally commit a password
or API token to those repos. But the factory's **own repository** — which holds
far more credentials (Jira, Bitbucket, Grafana, Penpot tokens in local config
files) — has no such hook. The factory doesn't take its own medicine.

**Evidence it matters.** Two real near-misses during this build: a Grafana
service token was caught only by manual inspection just before a commit, and a
Penpot access token was accidentally pasted into a *tracked* example file (it
was moved to the gitignored config just in time).

**What to add.** Run the factory's own `scan.ps1 install-hook` against the
factory repo — one command, permanent protection.

### 10. Harden the config-protection hook

**Plain-language issue.** A "pre-tool-use hook" is supposed to stop anything
from modifying the factory's own configuration (`.claude/`) during a run. Today
it only checks direct file-write operations — but a shell command like
`Set-Content .claude/agents/x.md ...` walks straight past it. It also only
works when the session is started from the factory folder, and its audit log
is currently near-empty, meaning it hasn't been observing much.

**What to add.** (a) Inspect shell commands for write patterns targeting
`.claude/` paths, not just direct file writes; (b) document that factory
sessions must be launched from the factory root for the hook to apply;
(c) rotate/cap the audit log so it stays useful.

### 11. `jira.ps1 board-state` — one-call board query

**Plain-language issue.** Every wave, the coordinator agent needs the current
status of every Jira story/sub-task/bug ("the board state"). The Jira client has
no search command, so the orchestrator queries issues **one at a time** —
during this build it literally probed ECMS-42, ECMS-43, … ECMS-99 until it hit
a 404. Slow, wasteful, and fragile.

**What to add.** A `board-state <project>` command (one JQL search under the
hood) returning every issue with its type and status in a single call. Directly
speeds up every wave dispatch.

### 12. One-command infrastructure bootstrap

**Plain-language issue.** After a laptop restart, bringing the factory back up
is a manual sequence: start Docker Desktop, wait, start the minikube cluster,
optionally start the Penpot design server, re-create network tunnels. During
this build that recovery was done by hand more than once.

**What to add.** A `factory.ps1 up` script that performs the whole sequence in
order, verifies each service, and prints a readiness summary (and `factory.ps1
down` to stop everything cleanly). One command from cold laptop to working
factory.

### 13. Database backup/restore per environment

**Plain-language issue.** Each of the four environments (dev/qa/uat/prod) has
its own database. When the migration mechanism was switched to Flyway, each
database had to be wiped (`DROP SCHEMA`) — there was no way to keep the data
even if we'd wanted to. Also discovered: deleting an environment's namespace
does **not** delete its storage volume in minikube, which caused a confusing
"type already exists" failure.

**What to add.** `cicd.ps1 backup <project> <env>` and `restore` (a `pg_dump`
saved under the project's `.factory/backups/`). Makes resets non-destructive
and gives the "realistic UAT seed data" suggestion (#7) something to restore.

### 14. Concurrent-run lock

**Plain-language issue.** Nothing prevents two factory sessions from working on
the same project at the same time. Both would write the project's state file
and move the same Jira tickets — a recipe for silent corruption.

**What to add.** A simple lock file (who/when) checked at the start of every
run, with a staleness override. Second session gets a clear "already in
progress" message instead of a collision.

### 15. Fix documentation drift + a stray artifact

**Plain-language issue.** Found concrete drift: the orchestrator skill's
description still says "17-agent pipeline" — the factory has had 18 agents
since the reviewer was added. Also found an accidental nested
`.claude/skills/factory/.claude/settings.local.json` file (created by running a
session from the wrong folder) that should be deleted.

**What to add.** Fix both now (minutes), and optionally add a tiny consistency
check (agent count in docs vs files on disk) to the retrospective checklist.

### 16. Agent cost/token telemetry

**Plain-language issue.** Every agent invocation costs tokens (money), but the
factory records nothing about how much each wave, slice, or agent consumes.
There is no way to see whether an expensive model is assigned where a cheaper
one would do.

**What to add.** Attach token counts to the pipeline events already streaming
to Grafana, and add a cost panel to the pipeline dashboard — cost per wave,
per agent, per project.

---

## How these map to the existing architecture

Every suggestion follows the factory's established pattern, so none of them
disturb the core:

- **A new integration client** under `.claude/{area}/{tool}.ps1` (like
  `security/scan.ps1`, `grafana/grafana.ps1`).
- **A pipeline step** in `SKILL.md` with an opt-out (`skip {area}`) and the rule
  that a failure routes through the existing fix loop (or, for non-gating items,
  never blocks the build).
- **Agent guidance** where an agent owns the new work (e.g. QA owns a11y tests).
- **A telemetry event** to Grafana Loki and **a Confluence page** for results,
  consistent with everything else.

This keeps the factory's principle intact: each concern is a single, focused,
independently-skippable capability.

---

*Prepared from two full scans of `.claude/` (agents, integration clients,
hooks, skills), `CLAUDE.md`, and the editorial-cms run artifacts. These are
proposals for discussion — none are implemented yet.*
