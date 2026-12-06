---
name: factory
description: Turn a plain-English project idea into a fully structured, working, deployed project via VERTICAL SLICES — a 21-agent pipeline (requirements interview → analyze → risk register → product plan → story → spec → bootstrap → ux design published to Confluence + Penpot → foundation slice → coordinator-driven developer/qa waves, each artifact built once in dev then PROMOTED through the four minikube environments dev → reviewer code-review gate → qa verification → uat PM review → prod, with feature-flag dark launches and dual-state QA → security scan → validate → user guides → publish to Bitbucket with CI → cadence-triggered retrospective) with 5 human approval checkpoints plus a Human Review gate before any story is built, mirrors the whole build in Jira (Epics → Stories → Sub-tasks, a continuous Kanban backlog, board; bugs outrank new development), documents everything in a per-project Confluence space, and streams pipeline telemetry to Grafana Cloud. Works GREENFIELD (a new project from an idea) and BROWNFIELD (`/factory adopt <path|git-url>`: a codebase-analyst agent onboards an existing repo the factory did not build, then change requests flow through the same agents and gates; `/factory tasks <project>` turns it into validated coding tasks for evaluating AI). Invoke when the user says /factory or asks to build a new project from an idea or to work on an existing codebase.
---

# Software Factory — /factory

Transform any plain-English idea into a fully structured, working project using a chain of specialized agents with human approval at key checkpoints. The factory also follows a real Agile process: every unit of work is tracked in **Jira** as an Epic, Story, or Sub-task, held in one continuous **Kanban backlog** (no sprints — work is pulled by priority and readiness, not batched into time-boxed iterations), and moved across the board as agents build. Ceremonies that used to be sprint-boundary events (tech-debt paydown, the retrospective) instead fire on their own cadence — see "Cadence-Based Ceremonies" below.

## Invocation

| Mode | Command | What happens |
|---|---|---|
| **Greenfield** | `/factory "<your idea>"` | The full pipeline below, from the requirements interview to prod |
| **Brownfield: adopt** | `/factory adopt <path-or-git-url> ["<change request>"]` | Onboard an existing codebase the factory did not build (see BROWNFIELD MODE), then, if a change request is given, run it through the normal change flow |
| **Change** | `/factory "<change to an existing factory project>"` | PHASE 0 detects the project and offers resume / change / new; works the same for adopted projects |
| **Tasks** | `/factory tasks <project> [--count N]` | Turn an adopted or factory-built project into validated coding tasks for evaluating AI (see TASK MODE); `N` = how many seeded bug-fix tasks to plant (`mutate.mjs --count`, default 5) |

`$ARGUMENTS` contains the raw text after `/factory`. If it starts with `adopt` or `tasks`, follow that mode; if it is a local path to an existing repository or a git URL with no other text, treat it as `adopt`. Otherwise it is an idea (greenfield) or a change request (PHASE 0 decides).

---

## BROWNFIELD MODE — adopt an existing codebase

Greenfield runs produce the requirements, tech direction and spec themselves. A codebase the factory did not build has none of that, so brownfield mode **reconstructs it from the code first**; after that, the project is an ordinary factory project and every later phase (change requests, the Human Review gate, waves, reviews, promotion, retrospectives, task mode) works unchanged. Run the normal pre-flights first.

**B1+B2 in one command (preferred).** After confirming the slug, run `node brownfield/adopt.mjs <path-or-git-url> <slug>`: it performs B1 and B2 exactly as described below (import a copy, rename the origin to `upstream`, run the `codebase-analyst`, build the repo's **knowledge graph** (`brownfield/graph.mjs`: deterministic, no model calls - files, imports, exported symbols, routes, test links, churn, import cycles; written to `.factory/knowledge-graph.{md,html,json}`) so the analyst orients with it, split its document into the `.factory/` files, rebuild the graph to link the reconstructed requirements (FR → files and tests) and the unbuilt features, save the analyst's **project profile** as `.factory/project.json` - language, source and test folders, test runner, coverage tool, deployability; every later step reads it, so nothing assumes a language - restore any changed lockfile, write `state.json` with `phase_completed: "analyzed"`). Show the profile at Checkpoint B so the human can correct it. Read its output and the files, push the `agent_run` telemetry from `state.json.analyst`, then go to B3. Do B1/B2 by hand only if the script is unavailable.

**B1 — Import (never touch the origin).**
- Derive the slug from the repo name; confirm it with the user (it becomes the shared key everywhere, as in Workspace Provisioning).
- A git URL → `git clone <url> output/{slug}`. A local path → `git clone --no-hardlinks <path> output/{slug}` if it is a git repo, else copy it and `git init` + one "import" commit. The factory works only on this copy: it **never pushes to the origin remote** — rename that remote to `upstream` and add the factory's own Bitbucket remote only when publishing is enabled.
- Create `output/{slug}/.factory/` and write `state.json` with `"origin": {"type": "brownfield", "source": "<path-or-url>", "commit": "<HEAD sha>"}`, `phase_completed: "imported"`.

**B2 — Analyze.** Read `.claude/agents/codebase-analyst.md` and spawn the `codebase-analyst` with `REPO DIR`, `ORIGIN` and the optional `CHANGE REQUEST`. Split its document into `.factory/analysis.md` (sections 1, 2, 6, 7), `.factory/requirements.md` (section 3), `.factory/spec.md` (section 4) and `.factory/test-baseline.json` (the JSON in section 5). If it reports `lockfileChanged: true`, restore the lockfile with `git checkout -- <lockfile>`. Push the `agent_run` telemetry as for every agent.

**B3 — CHECKPOINT B (baseline approval).** Publish the four documents through the Confluence Review Flow (pages `Brownfield Analysis`, `Requirements`, `Technical Specification`, `Test Baseline`), plus `.factory/knowledge-graph.md` as a supporting page `Knowledge Graph` (its module map is Mermaid, rendered like every diagram; not a gate - point the human at `.factory/knowledge-graph.html` to explore it locally), ping Slack, and ask:

> "I've analyzed **{slug}**: {summary}. {n} epics / {m} requirements reconstructed, {k} unbuilt features found, test baseline {passed}/{total} green ({failed} pre-existing failures). Approve this baseline, edit the Confluence pages, or tell me what I got wrong."

Reconcile edits exactly as at every checkpoint. On approval record `approvals.baseline = true` and also `approvals.requirements/analysis/spec = true` (the baseline stands in for Checkpoints #1, #2 and #5 of the original build), store the documents in `state.json` (`requirements`, `analysis`, `tech_spec`, `test_baseline`), set `phase_completed: "adopted"`, and provision workspaces (Workspace Provisioning; Jira gets the reconstructed epics, no stories yet).

**B4 — Continue.**
- With a change request → run PHASE 0's **change** flow as written. It now works because `state.json` exists. Brownfield adjustments apply throughout that flow:
  - **Knowledge graph**: every agent working on the change orients with `.factory/knowledge-graph.md`; the spec-writer lists a **BLAST RADIUS** (callers, tests and requirements of what it modifies) from it; the reviewer gets `node brownfield/graph.mjs impact <repo> <changed files>` for the diff; the graph is rebuilt after every merge (`node brownfield/graph.mjs build <repo>`).
  - **No foundation slice and no scaffold**: the code already exists. Developers are told "You are MODIFYING an existing project you did not write: read the surrounding code first and follow the conventions in `.factory/spec.md`."
  - **Regression gate = the test baseline.** The full suite must stay at least as green as the baseline (`test-baseline.json` at adoption, re-run when each change is planned); tests that were already failing are not blamed on slices and never handed to their developer (file them once as Jira Bugs labelled `factory-preexisting` so a human can schedule them).
  - **Red before green.** Every slice adds at least one test, and every new developer test must FAIL on a clean checkout of the pre-change code with only the tests copied in, and pass with the change (`redCheck` in `taskmode/lib.mjs`). A test that passes without the change cannot detect it: it goes back to the developer.
  - **Coverage gate = changed lines ≥ 90% + no regression.** Legacy code is often under 90%, so the hard gate judges only the executable lines a slice adds or modifies (≥ 90%, `COVERAGE_MIN` overrides), and the total may not fall below the baseline (or below 90% when the baseline was above it). Coverage that cannot be measured FAILS the gate, unless the human recorded `"coverage": { "waived": "<reason>" }` in `.factory/project.json`; never write a waiver yourself.
  - **Deploy**: if the project has no `deploy/` artifacts, the cicd-deployer writes them at the first deploy; a project that can't run in the cluster can `skip deploy` without blocking anything.
  - **Design binding**: if there is no `design/` folder, the ux-designer documents the EXISTING UI as the design system (tokens and components read from the code) before any new UI work, so new screens match the old ones.
  - **Without Jira** (`skip jira`): use `brownfield/change.mjs` for the same flow with the same agents and gates, its state kept in `.factory/state.json`: `plan <slug> "<request>"` (story-writer stories + spec-writer delta spec, then **stop at Human Review**), then `build <slug> <id>` once the human has authorized it (developer → integration gate: baseline regression, red-before-green, changed-line coverage, 2 fix attempts → reviewer with one rework round → merge → cicd-deployer adapts deploy artifacts on the first deploy → dev → promote qa with the qa agent verifying live → promote uat with the product-manager in UAT_REVIEW → promote prod; projects that don't deploy get local QA instead). A failed gate or a second CHANGES_REQUESTED parks the change for the human. **The human's moves are not yours to make**: `authorize` (Human Review → In Development), `rework` (one more round after the reviewer parked a change) and `deliver` (resume delivery of an approved change parked after merge) are refused to agents - `change.mjs` accepts them only from a person at a terminal who types the confirmation, or from the Factory Console's **Change requests** panel, and the pre-tool-use hook blocks you from running them. Tell the human which move is waiting and where to make it (the Console's **Change requests** on the project page, or `node brownfield/change.mjs <move> <slug> <id>` in their own terminal); a reply in chat is never the move. When the move is made (the console tells a waiting run), run `build <slug> <id>`: it carries on from the move (full build, extra rework round, or resumed delivery).
- Without a change request → stop at `adopted` and tell the user how to continue (a change request, or task mode). `node brownfield/change.mjs approve-baseline <slug>` records Checkpoint B when the run is driven without Confluence; run it only after the human approves (Checkpoint B is an approval checkpoint like #1-#5; the human can also approve it under **Change requests** in the Console).

---

## TASK MODE — turn a project into validated coding tasks

`/factory tasks <project>` works on any adopted or factory-built project. It produces coding challenges for evaluating AI agents, each with requirements, a reference solution and hidden tests that are **proven** to judge it. The engine is `taskmode/` (see its README); this mode wires it to the factory's own agents:

| Step | Who | Output |
|---|---|---|
| Find candidates | `taskmode/mine.mjs` | modules with real logic covered by the suite; unbuilt features from `.factory/analysis.md` / stubs |
| New-feature tasks | **story-writer** → **developer** → **reviewer** (`MODE: TEST AUDIT` + code review; one fix round) via `taskmode/newfeature.mjs` | requirements, the reference implementation, new unit tests |
| Bug-fix and rebuild tasks | `taskmode/mutate.mjs` (seeded, deterministic) and `taskmode/generate.mjs` (AI author) | starting states from existing code |
| Validate (no AI) | `taskmode/validate.mjs` | kept only if the hidden tests fail before and pass after, identically over 3 runs, with every pre-existing test green, no test edits and no leaks |
| Evaluate | `taskmode/solve.mjs --oracle`, then `--model <m>` | solver results from a leak-free sandbox |
| Evidence | `taskmode/report.mjs` | `output/{slug}-tasks/evidence/REPORT.md` |

**Wiring.** Write a config for this project at `output/{slug}-tasks/taskmode.json` (never edit the shipped `taskmode/config.json`; one config per codebase): `repo` = `../{slug}`, `ref` = its current HEAD, `repoName` = `{slug}`, `tasksDir` = `tasks`, `runsDir` = `.runs`, `candidates` = `candidates.json`, and `featureTargets` = the unbuilt features from `.factory/analysis.md` / `requirements.md` ("Unbuilt" section) that can be built as a pure module with unit tests - each with `id`, `title`, `module` (the stub file), `testFile`, `area`, a one-paragraph binding `scope` (what is in, what is explicitly out), and optionally `context`. Show the human the list and the expected cost (about $1 per new-feature task, $0 for seeded tasks, a few cents per solver run with Haiku) and **wait for approval before any model call**. Then run every stage with `TASKMODE_CONFIG=output/{slug}-tasks/taskmode.json` set, in order: `mine.mjs`, `newfeature.mjs --all`, `mutate.mjs --seed <n> --count <N from the command, default 5>`, optionally `generate.mjs`, `validate.mjs all`, `solve.mjs --oracle` (must be 100%; anything less is a harness bug - stop and report), `solve.mjs --model haiku --skip-done` (and other models if the human asked), `report.mjs`. Publish `output/{slug}-tasks/evidence/REPORT.md` (the report goes next to the config) to Confluence as "Task Factory Report". A task the reviewer agent does not approve is never published, even if the validator passes it.

---

## PHASE 0 — Resume & Change-Request Detection (run before anything else)

The factory persists pipeline state to `output/{project}/.factory/state.json` as it runs (see "Pipeline State" below). Before starting fresh:

1. Glob for `output/*/.factory/state.json`. If none exist → fresh build; continue to the Jira Pre-flight. (Adopted brownfield projects have a state file too, with `origin.type = "brownfield"` and `phase_completed: "adopted"` or later: treat them exactly like factory-built projects, applying the BROWNFIELD MODE adjustments in the change flow.)
2. If any exist, read them. If `$ARGUMENTS` clearly refers to one of those projects (same product, an addition/change to it, or names it), or a state file shows an interrupted run (`phase_completed` is not `"done"`), ask the user:

   > "I found an existing factory project: **{project_name}** (last completed phase: {phase_completed}).
   > - **resume** — continue that run from where it stopped
   > - **change** — treat your input as a change request: new stories are added to the same continuous backlog
   > - **new** — ignore it and build a fresh project"

3. **resume**: reload every stored value from `state.json` (project_name, project_type, tech_stack, features_list, requirements, product_plan, user_stories, tech_spec, pool_size, waves) and the Jira mapping from `output/{project}/.jira/tickets.json` — including `jira_project_key` (the `projectKey` field), which every jira.ps1 call needs as `-Project`. If the run stopped inside Phase 4, do NOT guess what survived: the coordinator re-reads the Jira board (story + sub-task statuses are the truth of what got built) and dispatches from there. Skip every phase whose approval is already recorded in `approvals` — do NOT re-ask for approvals already given. Jump to the first phase after `phase_completed` and continue normally.

4. **change** (backlog addition — NOT a new sprint; there are no sprints): reload stored context, then run this shortened pipeline:
   - **Requirements (delta)**: run the requirements-researcher for ONE interview round about the change request (`CHANGE REQUEST CONTEXT` = existing requirements + the request); skip the round if the request is already unambiguous. Then SYNTHESIZE a **delta requirements document** and get a quick user confirmation. Append it to `requirements` in `state.json`.
   - **Risk (delta)**: run the `risk-analyzer` in `MODE: DELTA` with the delta requirements + the PRIOR REGISTER (`.factory/risk-register.md`) — it carries forward/re-scores/closes/adds risks (ids stable). Update the register file, republish the Confluence "Risk Register" page, push `risk_analysis mode=delta` event. New High risks ride along at the delta-plan checkpoint.
   - **Product plan (delta)**: run the product-manager with the existing plan + the change request (`CHANGE REQUEST CONTEXT`) + the updated RISK REGISTER — it returns a delta plan (priorities/flags for the new work only). Approval Checkpoint #3 applies to the delta plan.
   - **Stories**: run story-writer with the existing stories PLUS the delta requirements, delta product plan, and change request; it must return ONLY new or changed stories, numbered continuing after the last existing story. Approval Checkpoint #4 applies to these new stories only.
   - **Jira** *(if enabled)*: create the new stories directly in the SAME project (and a new epic if they form a new theme) — no sprint bookkeeping, nothing to close or start; a Kanban project has one continuous backlog. Move the approved new stories → **Ready for Development** (`-Agent story-writer`). APPEND to `.jira/tickets.json` — never overwrite existing mappings. Increment `change_request_count` in `state.json` (used only for branch/report naming, never for gating).
   - **Spec**: run spec-writer for a **delta spec** — only what changes in the existing codebase (new/modified files, models, endpoints, components). Approval Checkpoint #5 applies.
   - **Tech-debt paydown before this batch** *(skip if the user replied `skip refactor`)*: read `.claude/agents/refactorer.md` and spawn the `refactorer` on the existing committed codebase. Give it the delta spec + design (the conventions), the last retro (`.factory/retro/*`), and a `refactor/backlog-{change_request_count}` branch cut off master. Precondition: the full test suite is **green** (a red baseline means real bugs — run the fix loop first, don't refactor over red). It pays down **SAFE, behavior-preserving** debt only (the full suite stays 100% green before AND after — that is the gate), maintains the **living Tech-Debt Register** (`.factory/tech-debt.md`, published to the Confluence **"Tech Debt Register"** page — idempotent, stable H1), and files each applied refactor as a **Task** under a **"Tech Debt & Refactoring"** epic (create it once with `create-epic`; then `create-task "<refactor>" "<detail>" <EPIC> -Size …` — `factory-ai-generated` by default). The refactor Tasks ride the **same branch → PR → reviewer → promote dev→qa→uat→prod flow** as slices (the full regression suite is the QA gate; PM review confirms "no user-facing change"); risky/behavior-changing items are NOT applied — they stay in the register as proposals for the human to schedule as real stories. Push a `refactor` Grafana event *(if enabled)* with the applied/deferred counts. *(Refactor Tasks are pre-authorized and do NOT pass the Human Review gate: approving the delta spec — Checkpoint #5 — authorizes this safe, behavior-preserving, green-suite-proven pass; `skip refactor` remains the opt-out.)* This runs independently of — and in addition to — the ongoing cadence-triggered retrospective/refactor cycle described under "Cadence-Based Ceremonies."
   - **Human Review gate (Step 4b.9)**: after the delta spec (+ any design update) and the refactor pass, run the gate for the NEW stories — move them to **Human Review**, present the updated document package (delta requirements/plan/spec, refreshed risk register, design deltas), and WAIT for the human to move authorized stories to **In Development**. Nothing dispatches otherwise. (Same mechanic as the initial build's gate — see Step 4b.9; it is not a sprint-boundary event, it is a planning-pass event, and this is simply another planning pass.)
   - **Phase 4**: the new stories are new SLICES — the coordinator dispatches them in waves exactly like a fresh build (foundation already exists, so wave 0 is skipped). Tell every developer explicitly: "You are MODIFYING an existing project — read existing code before writing, preserve existing behavior; the additive-migrations rule applies." QA adds the new slices' tests and updates the `tests/README.md` traceability matrix; regression runs per wave as always.
   - **Security**: Step 4e always runs on a change request (never "delta" — a scan covers the whole project), so regressions in previously-clean scans are caught.
   - **Validation**: the validator runs the FULL test suite (old + new) so regressions in existing stories are caught, then audits the new stories' criteria. The fix loop (Step 4g) applies as usual.
   - **User guides**: run Step 4g.7 in `update` mode with CHANGED STORIES — the technical-writer updates only affected guide sections (H1 titles stay stable) and the same Confluence pages are updated in place.
   - **Publish**: Step 4h runs as usual — the new commits are pushed to the same Bitbucket repo.
   - **Observability**: run Step 4c.5 only if the delta adds new routes/pages or the project was never instrumented; tell the agent it is MODIFYING an instrumented app — keep the canonical metric names and job label intact. Grafana events are pushed throughout as usual.

---

## Pipeline State — write as you go

Maintain `output/{project_name}/.factory/state.json` (create the `.factory/` directory on first write). Update it after every approval checkpoint and after each Phase 4 step completes:

```json
{
  "idea": "<original $ARGUMENTS>",
  "project_name": "...", "project_type": "...",
  "tech_stack": "...", "features_list": "...",
  "requirements": "<full approved requirements document>",
  "interview_transcript": "<all Q&A rounds>",
  "product_plan": "<full approved product plan - priorities, flags, breakdown, slicing>",
  "feature_flags": "enabled | disabled  (per-project choice, asked in Phase 1.7)",
  "user_stories": "<full approved text>",
  "tech_spec": "<full approved text>",
  "approvals": { "requirements": true, "analysis": true, "product": true, "stories": true, "spec": false },
  "jira_project_key": "ECMS",
  "links": {
    "jira_board_url": "...", "confluence_space_url": "...",
    "requirements": "<Confluence page url>", "product_plan": "...", "risk_register": "...",
    "spec": "...", "design_system": "...", "wireframes": "...", "user_flows": "...",
    "design_preview_url": "<Claude Artifact url - the UX visual prototype>", "penpot_url": "...",
    "user_guide": "...", "bitbucket_url": "...", "grafana_dashboard_url": "...",
    "test_runs": "<Confluence 'Test Run Results'>", "security_report": "...", "environments": "..."
  },
  "pool_size": 2,
  "waves": [ { "n": 0, "slices": "foundation", "tag": "<sha>", "gate": "pass", "qa": "pass", "parked": [] } ],
  "phase_completed": "4b",
  "change_request_count": 0,
  "retro": {
    "cycle": 1,
    "stories_since_last_retro": 0,
    "flag_queue": [
      { "story": "KEY-12", "reason": "changes_requested", "agent": "developer", "severity": "normal", "at": "<ISO>" }
    ],
    "last_retro_at": { "cycle": 0, "sha": "<commit sha>", "at": "<ISO>" }
  },
  "fix_attempts": 0,
  "updatedAt": "<ISO timestamp>"
}
```

Store the FULL text of `requirements`, `user_stories`, and `tech_spec` — that is what makes resume and change-request mode possible. Set `phase_completed` to `"done"` in Phase 5. `links` is the cross-platform link registry that every Jira issue description points at — write each URL the moment its artifact is published (see "Cross-Platform Reference Links").

---

## Agent Cost Telemetry — push after EVERY agent completes *(skip if `grafana_enabled = false`)*

Every subagent completion reports its usage (token count, tool calls, duration) in its result metadata. Immediately after EACH agent finishes — including reviewers, QA, fix-loop re-spawns, and resumed agents — push one event (never gates; a failed push is noted once and skipped):

```
powershell -File .claude/grafana/grafana.ps1 event {project_name} agent_run agent={agent-name} stage={phase-or-wave, e.g. 4c, wave-2, fix-1, uat-review} slice={slice-or-none} model={haiku|sonnet|opus} tokens={subagent_tokens} tool_uses={n} duration_ms={n}
```

This lights up the "Agent tokens / Tokens by agent / Agent runs" panels on the per-project "Pipeline - {project}" dashboard — cost per wave, per agent, per project. Use it in the retrospective: model assignments (opus vs sonnet) are judged with real numbers, not intuition.

---

## Agent Feedback Loop — apply on EVERY agent spawn

Approved retrospective feedback lives in `.claude/feedback/{agent-name}.md`. Before spawning ANY subagent in this pipeline, check for its feedback file; if it exists, append its full contents to the agent's context under the heading:

```
LESSONS FROM PAST RETROSPECTIVES (apply these unless they conflict with this run's explicit instructions):
```

This is how the factory learns between retrospective cycles — never skip it, and never write to `.claude/feedback/` outside the approved Phase 5.5 flow.

---

## Cadence-Based Ceremonies — what replaced the sprint boundary

**There are no sprints.** Work flows continuously: stories are pulled off one Kanban backlog by priority and readiness, built in waves, and promoted dev → qa → uat → prod individually. Nothing waits for a batch to close, because no batch exists.

Two ceremonies used to fire "at sprint end". They now fire on their own cadence, driven by state you maintain in `state.json.retro`:

### The per-story flag check — run after EVERY story reaches Done

When a story completes its promotion to prod and moves to **Done**, do ONE cheap, rule-based check (no agent spawn, no tokens): did anything about this story's journey deserve to be remembered?

**Flag it** (append to `state.json.retro.flag_queue`) when ANY of these is true:
| Condition | `reason` | `severity` |
|---|---|---|
| Needed more than one fix attempt at the integration gate | `fix-attempts` | normal |
| Reviewer returned `CHANGES_REQUESTED` on any of its PRs | `changes_requested` | normal |
| QA or PM UAT rejected it (it passed through Return to Development) | `qa-bug` | normal |
| A QA-found Bug was filed against it | `qa-bug` | normal |
| A CRITICAL/HIGH security finding traced to its slice | `security` | **high** |
| The human corrected its design/scope at the Human Review gate | `human-correction` | normal |
| The SAME agent has now been flagged on two consecutive stories | (keep original) | **high** |

Push `retro_flag` telemetry per flag *(if grafana enabled)*. Always increment `retro.stories_since_last_retro`, flagged or not.

**A clean story costs nothing** — no flag, no agent, no page. Most stories should pass through silently.

### The retrospective trigger — whichever fires FIRST

Run the retrospective (Phase 5.5) the moment ANY of these becomes true:

1. **Flag count** — `flag_queue` holds **3 or more** flags. (Let it reach 5 only if a wave is mid-flight; never start a retro while developers are still building — finish the wave, then run it.)
2. **Severity override** — ANY flag with `severity: high` lands. Run it **immediately**, at the next wave boundary, regardless of count. A security finding or the same agent failing twice in a row is already a pattern; waiting for two more is waiting for the same mistake to be made twice more.
3. **Story ceiling** — `stories_since_last_retro` reaches **20**, even with an empty flag queue. A long quiet stretch still deserves one look.

These numbers are the default, not scripture: `RETRO_FLAG_THRESHOLD` (3), `RETRO_STORY_CEILING` (20) override them. Tune from real runs; the retrospective itself is the place to recalibrate.

**On trigger:** push `retro_trigger` (with the reason that fired), run Phase 5.5, and on completion reset — `flag_queue = []`, `stories_since_last_retro = 0`, `cycle += 1`, `last_retro_at = {cycle, sha, at}`. The tech-debt paydown (refactorer) runs right after an approved retro, before the next wave dispatches, on branch `refactor/cycle-{cycle}` — the retro says what hurt, the refactorer fixes what it can.

### Everything else is per-slice, continuously

Code review, QA verification, and PM UAT review were never sprint-bound — they fire per story/slice and are unchanged. The security scan (4e) and implementation validator (4f) now run **per wave** rather than "after the sprint's last wave": each wave's artifact is scanned and audited before it promotes, which catches regressions earlier than the old batch scan did.

---

## Jira Pre-flight (run once per session, before Phase 1)

This factory syncs work to Jira. Before doing anything, verify the connection:

1. Run: `powershell -ExecutionPolicy Bypass -File .claude/jira/jira.ps1 test`
2. If it prints `OK — authenticated as ...`, Jira is ready. Note the project key it reports. Then make sure the SITE-LEVEL factory workflow exists (one-time per Jira site, idempotent — creates the 10 global statuses, the saved **"Software Factory Workflow"**, and its scheme; every factory project shares this ONE workflow):
   ```
   powershell -File .claude/jira/jira.ps1 ensure-workflow
   ```
3. If it errors (missing env vars / auth failure), tell the user:
   > "Jira isn't configured yet. Follow `.claude/jira/README.md` (copy `config.local.ps1.example` → `config.local.ps1`, add your API token), then re-run `/factory`. Or reply **skip jira** to run the factory without Jira tracking."
   - If the user replies **skip jira**, set `jira_enabled = false` and omit every Jira step below.
   - Otherwise wait until `test` passes, then set `jira_enabled = true`.

All Jira commands below run through `.claude/jira/jira.ps1`. Never call the Jira API directly. Capture the key/id each command prints (last line of stdout) and store it for later steps.

**Agent attribution:** every jira.ps1 call that creates, transitions, or comments MUST carry `-Agent {responsible-agent-name}` — the board then tracks who did what (creates get a `factory-agent-*` label + byline, transitions get an attribution comment, comments get a prefix). The snippets below name the right agent; use `orchestrator` for actions no pipeline agent owns.

**Reference links — Jira is the single navigation hub:** every jira.ps1 call that CREATES an issue (`create-epic`/`create-story`/`create-task`/`create-subtask`/`create-bug`) MUST also carry `-Refs "{refs_spec}"`, so the description links out to the Confluence pages, the UX visual prototype, the Penpot canvas, the repo and the dashboards — a human on the board never has to hunt across five platforms. `link-refs` refreshes those blocks whenever a later phase publishes another document. See "Cross-Platform Reference Links".

**Bug placement + traceability + ODC:** bugs attach by SCOPE —
- **Story-level bug** (a defect in one slice): `create-bug "<summary>" "<description>" <STORY-KEY>` — a "Relates" link to that story (a Story can't be a Bug's parent in team-managed Jira, so the bug stays a first-class Bug with its own priority/board card, linked). Multiple affected stories → comma-separate them (`<STORY-A,STORY-B>`).
- **Epic-level / integration bug** (a cross-story defect with no single owning story): `create-bug "<summary>" "<description>" "<affected-STORY-KEYS,csv or empty>" -Epic <EPIC-KEY>` — this sets the bug's **parent to the epic** (nested under it, as Jira's standard hierarchy allows) and still Relates-links every affected story passed positionally.

Every `create-bug` also carries (b) `-Fr "<FR id(s)>"` so the bug traces to its requirement in the RTM, and (c) `-Odc "activity=…;trigger=…;type=…;qualifier=…;impact=…"` for Orthogonal Defect Classification. Whole-project bugs (e.g. dependency CVEs) may omit `-Fr`. `jira.ps1 classify-bug <KEY> -Odc … -Fr …` retro-classifies; `jira.ps1 link <FROM> <TO> [type]` adds an after-the-fact link. Stories are created with `-Fr` (from their `Covers: FR-x.y` lines) so Jira is queryable by requirement (`labels = "FR-1.1"`).

**Board = 10 statuses: 8 flow stages (To Do → Ready for Development → Human Review → In Development → Code Review → QA Review → PM Review → Done) plus `Return to Development` (rework lane) and `Parked` (holding pen)** — created once per site by `ensure-workflow`, mapped to board columns per project by `setup-board` in Phase 2.5; the only manual step is **swimlanes set to group by Epic** (Board settings → Swimlanes). *(Legacy `JIRA_PROJECT_STYLE=team` projects use per-project `ensure-status` and may need columns added in the UI.)* This is a **Kanban board with one continuous backlog — no sprints**: cards flow across the columns whenever they are ready, ordered by priority (P0/P1/P2) and file-ownership readiness, never batched into a time-boxed iteration. **Human Review = the human authorization gate (control mechanism)**: once a planning package is ready (requirements, research/analysis, product plan, stories, architecture/spec, UI/UX design, risk register) — the initial build's package, or a later change request's delta package — the orchestrator moves the backlog stories it covers from Ready for Development to **Human Review** and STOPS moving them — **the factory NEVER moves a story into In Development; only the HUMAN does, manually, after reviewing the documents. A story the human has not moved is never dispatched or built.** **Parked = the human decision queue**: gate-budget exhaustion or the token-budget guard (>125% of estimate) moves a story there with a comment; the factory never dispatches from Parked and never moves a card out — the human unparks by dragging it to **In Development** (the human is the authorizer). The issue hierarchy is the standard **Epic → (Story | Task) → Sub-task** (`create-epic` / `create-story <…> <EPIC>` / `create-task <…> <EPIC>` for standalone infra/chore Tasks / `create-subtask <…> <STORY-or-TASK>`). **Every item is AI-generated or Manual** (`create-*` defaults to AI-generated → `factory-ai-generated` label + `Source` field; `-Source Manual` for human-owned work → `factory-manual`). **The developer agent works ONLY on `factory-ai-generated` items** — manual tasks are never auto-worked. Three custom fields carry planning data on the card when configured — **Expected Tokens**, **RTM Tag**, **Source** — with the labels (`size-*`, `FR-*`, `factory-ai-generated`/`factory-manual`) as the always-present source of truth. Stage ownership: the orchestrator creates issues (**To Do**) and owns gate transitions; story-writer → **Ready for Development** on approval; orchestrator → **Human Review** when a planning package is complete (Step 4b.9); **HUMAN (only) → In Development** — the manual authorization to build; orchestrator → **Code Review** (PR open) → **QA Review** (qa) → **PM Review** (uat) → **Done** (prod). Idempotent on resume/later backlog additions.

**Requirement Traceability Matrix (RTM):** at Phase 5 (and refreshed whenever the board changes materially) generate the RTM from live Jira labels + the requirements doc and publish it:
```
powershell -File .claude/jira/rtm.ps1 {jira_project_key} output/{project_name}/.factory/rtm.md output/{project_name}/.factory/requirements.md
powershell -File .claude/confluence/confluence.ps1 ensure-page {jira_project_key} "Requirement Traceability Matrix" output/{project_name}/.factory/rtm.md
```
It shows FR → covering stories (status) → defects (with ODC), a coverage summary (gaps flagged), and an ODC distribution analysis (defects by activity/trigger/type/qualifier/impact) that surfaces process weak spots for the retrospective.

**Per-project workspace:** every generated project gets its OWN Jira project (its own board, epics, continuous backlog) — created in Phase 2.5 via `ensure-project`. Every `jira.ps1` call after that MUST carry `-Project {jira_project_key}` (the snippets below include it). The configured `JIRA_PROJECT_KEY` is only a fallback: if `ensure-project` fails because the token lacks project-creation (site admin) permission, tell the user, then either wait for permissions or fall back to the default project with `{jira_project_key} = JIRA_PROJECT_KEY` for this run.

---

## Security Pre-flight (run once per session, before Phase 1)

The factory runs an open-source security stack (Gitleaks, Semgrep, Trivy, OWASP ZAP) against every generated project in Step 4e. Verify tooling up front:

1. Run: `powershell -ExecutionPolicy Bypass -File .claude/security/scan.ps1 test`
2. If it prints `All scanners ready.`, set `security_enabled = true`.
3. If scanners are MISSING, tell the user which ones and how to install them (install commands are in `.claude/security/README.md`), then ask:
   > "Reply **install** to have me install the missing scanners now, **partial** to run only the available ones, or **skip security** to run the factory without security scanning."
   - **install** → run the winget/pip commands from the README, re-run `test`, then set `security_enabled = true`.
   - **partial** → `security_enabled = true` (missing scans are reported as SKIPPED, never treated as clean).
   - **skip security** → `security_enabled = false` and omit Step 4e and all security routing below.

All security commands run through `.claude/security/scan.ps1`. Never invoke the scanners directly.

---

## Bitbucket Pre-flight (run once per session, before Phase 1)

The factory publishes every generated project to Bitbucket Cloud AND runs a **story-scoped PR review flow** (each wave builds on a `wave/{W}` branch → one small PR per completed story → the reviewer reviews each PR → merge on approval → promote once the wave’s last PR lands). Verify the connection:

1. Run: `powershell -ExecutionPolicy Bypass -File .claude/bitbucket/bitbucket.ps1 test`
2. If it prints `OK - authenticated as ...`, confirm the token also has the **`pullrequest` (read + write)** scope — the PR flow needs it. A quick probe: `bitbucket.ps1 pr-for-branch <any-existing-repo-slug> master` (a `403` = the scope is missing). If good, set `bitbucket_enabled = true`. Note the workspace it reports.
3. If `test` errors (missing env vars / auth failure) **or the PR probe 403s**, tell the user:
   > "Bitbucket isn't fully configured. Follow `.claude/bitbucket/README.md` (copy `config.local.ps1.example` → `config.local.ps1`, add an API token **with the `pullrequest` read+write scope** — the factory raises a PR per wave), then re-run `/factory`. Or reply **skip bitbucket** to run without publishing or PR review."
   - If the user replies **skip bitbucket**, set `bitbucket_enabled = false`: omit Step 4h, and the wave/foundation review falls back to reviewing the **local diff** with commits straight to master (the pre-PR behavior).
   - Otherwise wait until `test` passes AND the PR scope is present, then set `bitbucket_enabled = true`.

All Bitbucket commands run through `.claude/bitbucket/bitbucket.ps1` (incl. `create-pr`/`pr-diff`/`approve-pr`/`decline-pr`/`comment-pr`/`merge-pr`). Never call the Bitbucket API directly, and never put credentials in a git command.

---

## Confluence Pre-flight (run once per session, before Phase 1)

The factory documents every generated project in Confluence: one SPACE per project (same key as its Jira project), with pages published as the pipeline produces each document. Verify the connection:

1. Run: `powershell -ExecutionPolicy Bypass -File .claude/confluence/confluence.ps1 test`
2. If it prints `OK - Confluence reachable ...`, set `confluence_enabled = true`.
3. If it errors, tell the user:
   > "Confluence isn't reachable. It reuses your Jira credentials by default — make sure Confluence is enabled on your Atlassian site, or set `CONFLUENCE_*` in `.claude/confluence/config.local.ps1` (see `.claude/confluence/README.md`). Or reply **skip confluence** to run the factory without documentation publishing."
   - If the user replies **skip confluence**, set `confluence_enabled = false` and omit every Confluence step below.
   - Otherwise wait until `test` passes, then set `confluence_enabled = true`.

All Confluence commands run through `.claude/confluence/confluence.ps1`. Never call the Confluence API directly. Every page is published with `ensure-page` (idempotent by title) so resumes and later backlog additions update pages in place.

---

## Penpot Pre-flight (run once per session, before Phase 1)

The factory publishes every project's UX design documents to Penpot (one Penpot project per factory project). Verify the connection:

1. Run: `powershell -ExecutionPolicy Bypass -File .claude/penpot/penpot.ps1 test`
2. If it prints `OK - authenticated as ...`, set `penpot_enabled = true`.
3. If it errors, tell the user:
   > "Penpot isn't running. Start the self-hosted stack (`docker compose -p penpot -f .claude/penpot/docker-compose.yaml up -d`), register the factory profile, and fill `.claude/penpot/config.local.ps1` (full walkthrough in `.claude/penpot/README.md`), then re-run. Or reply **skip penpot** to run the factory without design publishing."
   - **skip penpot** → `penpot_enabled = false`; omit the Step 4b Penpot publishing.
   (Penpot runs self-hosted on Docker Desktop — Penpot cloud blocks script API access behind a Cloudflare bot challenge.)

All Penpot calls go through `.claude/penpot/penpot.ps1`. A Penpot publishing failure never gates a build — note it and continue.

---

## PostHog Pre-flight (run once per session, before Phase 1)

The factory instruments every generated web app with PostHog product analytics (pageviews, autocapture, identified staff by id+role). Verify:

1. Run: `powershell -ExecutionPolicy Bypass -File .claude/posthog/posthog.ps1 test`
2. If it prints `OK - ingestion accepted...`, set `posthog_enabled = true`.
3. If it errors, tell the user:
   > "PostHog isn't configured. Free account at us.posthog.com, copy the Project API key into `.claude/posthog/config.local.ps1` (see `.claude/posthog/README.md`), then re-run. Or reply **skip posthog** to run without product analytics."
   - **skip posthog** → `posthog_enabled = false`; the observability-builder skips its analytics section and no analytics env vars are added.

All PostHog calls go through `.claude/posthog/posthog.ps1`. Generated apps receive the key only through their own deployment env (runtime, via bootstrap) — never baked in at build time. Analytics never gates a build.

**Analytics is per-env — real user journeys only.** The app manifest carries a `POSTHOG_KEY: "__POSTHOG_KEY__"` placeholder, and `cicd.ps1` injects the publishable `phc_` key (from the posthog config's `POSTHOG_PROJECT_KEY`) **only for the analytics envs — default `uat,prod`** — leaving **dev and qa empty (disabled)** so agent/QA test traffic never pollutes product analytics. Override the set with `POSTHOG_ANALYTICS_ENVS` (e.g. `"prod"` for prod-only). PostHog therefore lights up automatically as a build is promoted to uat/prod through the gates — no manual env flips, and a redeploy never resets it.

---

## Grafana Pre-flight (run once per session, before Phase 1)

The factory streams pipeline telemetry to Grafana Cloud and instruments every generated project (Step 4c.5). Verify the connection:

1. Run: `powershell -ExecutionPolicy Bypass -File .claude/grafana/grafana.ps1 test`
2. If both checks print `OK`, set `grafana_enabled = true`.
3. If it errors, tell the user:
   > "Grafana isn't configured yet. Follow `.claude/grafana/README.md` (Grafana Cloud free tier: service account token + Loki push credentials into `config.local.ps1`), then re-run `/factory`. Or reply **skip grafana** to run the factory without observability."
   - If the user replies **skip grafana**, set `grafana_enabled = false`: omit every `grafana.ps1` call below AND skip Step 4c.5 entirely.
   - Otherwise wait until `test` passes, then set `grafana_enabled = true`.

All Grafana commands run through `.claude/grafana/grafana.ps1`. Never call the Grafana or Loki APIs directly.

---

## Slack Pre-flight (run once per session, before Phase 1)

The factory pings the human on Slack whenever it needs a decision, and can take the answer straight from the thread. Verify the connection:

1. Run: `powershell -ExecutionPolicy Bypass -File .claude/slack/slack.ps1 test`
2. If it prints `OK - authenticated as ...`, `OK - posted to channel ...` AND `OK - can read replies`, set `slack_enabled = true` and `slack_can_ask = true`.
   - If the third line is a `WARN` (the app lacks a history scope), set `slack_enabled = true` but `slack_can_ask = false`: use `notify` only and take every decision in the terminal.
3. If it errors, tell the user:
   > "Slack isn't configured. Create a Slack app with the `chat:write` + `channels:history` bot scopes, install it, **invite the bot to your channel**, then fill `.claude/slack/config.local.ps1` (see `.claude/slack/README.md`). Or reply **skip slack** to run with terminal-only prompts."
   - If the user replies **skip slack**, set `slack_enabled = false` and omit every Slack call below.

### Asking the human - the STANDARD pattern (use at EVERY decision point)

When `slack_enabled` and `slack_can_ask`, a blocking question goes to Slack **as well as** the terminal - whichever answers first wins:

```
powershell -File .claude/slack/slack.ps1 ask "<the question>" -Title "<project> - <gate>" -Context "<phase / wave / story>" -Options "<yes | no | ...>" -Links "{refs_spec}" -TimeoutSec 540 -Mention
```

**The contract is the LAST line of its output, never the exit code (always 0):**

| Last line | Meaning | What you do |
|---|---|---|
| `REPLY: <text>` | the human answered in Slack | treat it EXACTLY as if typed in the terminal - same parsing, same rules, same reconciliation |
| `TIMEOUT` | nobody replied within `-TimeoutSec` | fall back to the terminal prompt and WAIT there |
| `UNAVAILABLE` | Slack unconfigured or unreachable | fall back to the terminal prompt and WAIT there |

**HARD RULES:**
- **Silence is NEVER approval.** `TIMEOUT` means keep waiting in the terminal - never proceed, never infer consent, never "assume yes because it timed out".
- **Slack can NEVER authorize a build.** The Human Review gate stays the human's own move — dragging the card in Jira, or moving it under **Your moves** in the Factory Console — to In Development. A Slack reply may prompt you to RE-READ the board (`jira.ps1 search`); the board is the only source of truth for what is dispatchable.
- **Slack never gates.** A failed Slack call is noted once and the pipeline continues through the terminal.
- **Long gates poll in ROUNDS, and the rounds are HARD-CAPPED.** Your shell invocations are capped around 600s, so never pass `-TimeoutSec` above ~540. `ask` prints `THREAD: <channel> <ts>` BEFORE it starts polling; to keep waiting, call `slack.ps1 wait -Thread <ts> -TimeoutSec 540` with that ts. **NEVER re-run `ask` to keep waiting** - it re-posts the question and spams the channel.
  **CAP: at most 3 wait rounds (~27 minutes) per gate.** Then STOP polling and hand back to the terminal, telling the human you have stopped watching Slack and how to resume. Every extra round wakes you and re-enters your whole context, burning tokens for nothing while the human is simply away from their desk - that is the single easiest way for this integration to waste real token budget.
  **Stopping loses NOTHING.** A reply posted later is still found by the next `wait` on the same ts, because the poll reads every message posted after the question (thread or channel) - the human can answer hours later and it is picked up on the next check. Silence still never approves.
  Between rounds, also re-check the real source of truth (the Jira board): the human may have acted without replying.
- Use `notify` (never `ask`) for anything that needs no answer, so the channel stays signal-rich:
```
powershell -File .claude/slack/slack.ps1 notify "<text>" -Title "<project>" -Context "<phase>" -Level {info|good|warn|error} -Links "{refs_spec}"
```
  Push `notify` at: run start, wave deployed, promoted to prod, gate/review/QA failure (`-Level error`), story Parked (`-Level warn -Mention`), security CRITICAL/HIGH findings, run complete.

## Deploy Pre-flight (run once per session, before Phase 1)

The factory deploys every finished project to the local minikube cluster in Step 4g.5 (docker image built and loaded, k8s manifests applied, /health smoke-tested, metrics shipped to Grafana Cloud). Verify the toolchain:

1. Run: `powershell -ExecutionPolicy Bypass -File .claude/cicd/cicd.ps1 test`
2. If it ends with `OK - CI/CD ready`, set `deploy_enabled = true`. A `STOPPED` cluster line is fine (it auto-starts on first deploy); a `MISSING - GRAFANA_PROM_*` line is fine too (deploys run, only metric shipping is skipped).
3. If it errors (docker/minikube/kubectl missing or daemon not running), tell the user:
   > "The CI/CD toolchain isn't ready. Follow `.claude/cicd/README.md` (one-time: WSL2 + Docker Desktop + minikube + kubectl, one reboot), then re-run `/factory`. Or reply **skip deploy** to run the factory without deploying."
   - If the user replies **skip deploy**, set `deploy_enabled = false` and omit Step 4g.5.
   - Otherwise wait until `test` passes, then set `deploy_enabled = true`.

*(Feature flags are NOT checked here — flagging is a per-project choice made in Phase 1.7, and the Unleash server is only verified in Phase 4, and only when the approved product plan actually contains flags.)*

All deploy commands run through `.claude/cicd/cicd.ps1`, and all flag commands through `.claude/unleash/unleash.ps1`. Never call `docker`, `kubectl`, `minikube`, or the Unleash API directly.

### Grafana events — push as you go *(all skipped if `grafana_enabled = false`)*

Telemetry must never break a build: if an `event` push fails, note it once and continue — do not retry in a loop, do not stop the pipeline. Push these one-liners at each milestone:

```
powershell -File .claude/grafana/grafana.ps1 event {project_name} run_start
powershell -File .claude/grafana/grafana.ps1 event {project_name} approval checkpoint={1|2|3|4|5}
powershell -File .claude/grafana/grafana.ps1 event {project_name} risk_analysis mode={initial|delta|refresh} open={n} high={h}
powershell -File .claude/grafana/grafana.ps1 event {project_name} token_estimate total={estimated_tokens} sized={n}
powershell -File .claude/grafana/grafana.ps1 event {project_name} token_overrun story={KEY} est={n} actual={n}
powershell -File .claude/grafana/grafana.ps1 event {project_name} refactor cycle={C} applied={a} deferred={d}
powershell -File .claude/grafana/grafana.ps1 event {project_name} retro_flag story={KEY} reason={fix-attempts|changes_requested|qa-bug|security|human-correction} severity={normal|high}
powershell -File .claude/grafana/grafana.ps1 event {project_name} retro_trigger cycle={C} reason={flag-count|severity-override|story-ceiling} flags={f} stories={s}
powershell -File .claude/grafana/grafana.ps1 event {project_name} phase_complete phase={4a..4h, incl. 4g.5, 4g.7}
powershell -File .claude/grafana/grafana.ps1 event {project_name} tests passed={X} failed={Y}          (after 4d and each fix-loop re-run)
powershell -File .claude/grafana/grafana.ps1 event {project_name} security_scan verdict={PASS|FAIL} critical={n} high={m}
powershell -File .claude/grafana/grafana.ps1 event {project_name} fix_attempt attempt={n}
powershell -File .claude/grafana/grafana.ps1 event {project_name} wave_start wave={W}
powershell -File .claude/grafana/grafana.ps1 event {project_name} wave_gate wave={W} result={pass|fail} parked={k}
powershell -File .claude/grafana/grafana.ps1 event {project_name} wave_deployed wave={W} tag={sha} slices={KEYS}
powershell -File .claude/grafana/grafana.ps1 event {project_name} review wave={W} slice={KEY} verdict={approved|changes_requested}
powershell -File .claude/grafana/grafana.ps1 event {project_name} promoted env={qa|uat|prod} tag={sha}
powershell -File .claude/grafana/grafana.ps1 event {project_name} lighthouse wave={W} verdict={pass|fail|skipped} perf={n} a11y={n} seo={n} bp={n}
powershell -File .claude/grafana/grafana.ps1 event {project_name} uat wave={W} slice={KEY} verdict={approved|rejected}
powershell -File .claude/grafana/grafana.ps1 event {project_name} slice_done wave={W} story={KEY} flag={ff|none}
powershell -File .claude/grafana/grafana.ps1 event {project_name} flags total={N} on={X} off={Y}                     (after flag creation and at Phase 5)
powershell -File .claude/grafana/grafana.ps1 event {project_name} flag_state flag={name} env={env} state={on|off} rollout={pct} target={t}   (one per flag+env, same moments)
powershell -File .claude/grafana/grafana.ps1 event {project_name} deploy_start
powershell -File .claude/grafana/grafana.ps1 event {project_name} deployed namespace={ns} tag={sha}
powershell -File .claude/grafana/grafana.ps1 event {project_name} deploy_failed reason={infrastructure|artifact-unresolved}
powershell -File .claude/grafana/grafana.ps1 event {project_name} published repo={bitbucket_url}
powershell -File .claude/grafana/grafana.ps1 event {project_name} run_complete criteria_passed={X} criteria_total={Y}
powershell -File .claude/grafana/grafana.ps1 event {project_name} retro cycle={C} feedback_items={X} agents={Y} recurring={Z}
powershell -File .claude/grafana/grafana.ps1 event {project_name} agent_run agent={name} stage={s} slice={slice} epic={EpicNameOrKey} model={m} tokens={n} tool_uses={n} duration_ms={n}   (after EVERY agent completes; `slice`+`epic` become Loki LABELS so the dashboard's $slice drill-down + per-epic breakdown work)
```

---

## Pre-flight Check

Before starting anything, confirm with the user:

> "**Software Factory starting.**
> Idea: **$ARGUMENTS**
>
> This will run through 20 specialized agents with 5 human approval checkpoints.
> First I'll interview you briefly to turn this idea into real requirements — no code will be written until you approve the technical specification.
>
> Type **yes** to begin, or **no** to cancel."

Wait for confirmation. If user says no, stop immediately.

---

## Confluence Review Flow — STANDARD at EVERY approval checkpoint  *(skip only if `confluence_enabled = false`)*

The human reviews each checkpoint artifact **in Confluence**, not only in chat — so they can read it properly and **edit it in place** before approving. This applies to ALL FIVE approval checkpoints AND the risk register:

| Checkpoint | Artifact | `.factory/` file | Confluence page title |
|---|---|---|---|
| (Phase 1) | Requirements Interview | `interview.md` | `Requirements Interview` |
| #1 | Requirements | `requirements.md` | `Requirements` |
| #2 | Tech Direction | `analysis.md` | `Tech Direction` |
| (1.6) | Risk Register | `risk-register.md` | `Risk Register` |
| #3 | Product Plan | `product-plan.md` | `Product Plan` |
| #4 | User Stories | `stories.md` | `User Stories` |
| #5 | Technical Specification | `spec.md` | `Technical Specification` |

The **Requirements Interview** page is not an approval gate — it is the raw stakeholder Q&A (every round's questions + the user's answers/defaults + any orchestrator scope decisions). Publish it in **Phase 1 right after the interview completes** (write `interview.md`, then `ensure-page {KEY} "Requirements Interview" ...`), alongside the Requirements page for Checkpoint #1, so the reasoning behind the requirements is reviewable and editable in Confluence too. On a change request, refresh it with the delta interview round.

At each checkpoint, do this **in order**:
1. **Publish first, ask second.** Write the artifact to its `.factory/` file, then `confluence.ps1 ensure-page {KEY} "{Title}" {path}` (idempotent — re-runs update the same page in place). THEN present a short summary in chat WITH the page link and ask for approval.
1.5. **Ping Slack** *(skip if `slack_enabled = false`)* - post the SAME question to Slack with the page link, so the human can review and approve from anywhere:
   ```
   powershell -File .claude/slack/slack.ps1 ask "<the checkpoint question>" -Title "{project_name} - Checkpoint #{N}" -Context "{artifact} published and ready for review" -Options "yes | or describe what to change" -Links "{Title}={page_url}" -TimeoutSec 540 -Mention
   ```
   Apply the standard contract: on `REPLY:` treat the text exactly as a terminal answer (INCLUDING the Confluence read-back in step 3 - the human may have edited the page and replied "continue" in Slack); on `TIMEOUT`/`UNAVAILABLE` keep waiting in the terminal. Never advance a checkpoint on silence.
2. **The human may respond three ways:** (a) reply **`yes`/`continue`** here → approve as-is; (b) **edit the Confluence page directly**, then tell you to continue → their edits are the source of truth; (c) request changes here → re-run the agent, re-publish, re-ask.
3. **Always reconcile before proceeding.** On any "continue" signal, run `confluence.ps1 get-page {KEY} "{Title}"` and diff the returned body against your `.factory/` file. If the human changed anything, treat the **Confluence page as authoritative**: fold their edits back into the `.factory/` file + `state.json` (+ Jira, if stories/spec already synced) and build from the EDITED content. If unchanged, proceed from your version. Never advance a checkpoint without this read-back.

**Space timing:** because publishing starts at Checkpoint #1, create the Confluence space at the FIRST checkpoint (Phase 1), not Phase 2.5 — `ensure-space "{project_name}" {KEY}` where `{KEY}` is the project key derived the same way Phase 2.5 derives it (reserve it in `state.json` as `jira_project_key` immediately; Phase 2.5's `ensure-project`/`ensure-space` are then idempotent no-ops for the space). If Confluence is disabled, checkpoints fall back to chat-only review.

---

## Cross-Platform Reference Links — Jira is the single navigation hub

The human works the **Jira board**. So every issue the factory creates carries the links back OUT to the platforms that hold its context — nobody should have to search Confluence, Penpot, Bitbucket and Grafana to find the documents behind a story. Every `create-*` call passes `-Refs "{refs_spec}"`, which appends a sentinel-delimited block to the description (URLs are rendered as REAL clickable ADF links, not plain text):

```
--- Reference Links (auto-maintained by the factory) ---
Requirements: https://acme.atlassian.net/wiki/spaces/ECMS/pages/12345/Requirements
Product Plan: https://acme.atlassian.net/wiki/spaces/ECMS/pages/12378/Product+Plan
Technical Specification: https://acme.atlassian.net/wiki/spaces/ECMS/pages/12402/Technical+Specification
Design - Design System: https://acme.atlassian.net/wiki/spaces/ECMS/pages/.../Design+-+Design+System
Design - Wireframes: https://.../Design+-+Wireframes
Design - User Flows: https://.../Design+-+User+Flows
Visual Prototype (UX): https://claude.ai/public/artifacts/ab12cd34-...
Penpot (design canvas): http://localhost:9001/#/dashboard/recent?team-id=...
Risk Register: https://.../Risk+Register
Repository: https://bitbucket.org/acme/editorial-cms
Dashboards: https://acme.grafana.net/d/factory-editorial-cms
Board: https://acme.atlassian.net/jira/software/c/projects/ECMS/boards/12
--- end Reference Links ---
```

**The registry.** Keep the live URLs in `state.json` under `links` — ONE place, written the moment each artifact is published: `ensure-page` prints `created:/updated: <url>` (and `confluence.ps1 page-url {KEY} "{Title}"` re-reads it later), the Artifact publish returns the visual-prototype URL, and `penpot.ps1 url` / `bitbucket.ps1` / `grafana.ps1` supply the rest. `{refs_spec}` is that registry rendered as a `;`-joined list of `Label=url` pairs:

```
-Refs "Requirements={links.requirements};Product Plan={links.product_plan};Technical Specification={links.spec};Design - Design System={links.design_system};Design - Wireframes={links.wireframes};Design - User Flows={links.user_flows};Visual Prototype (UX)={links.design_preview_url};Penpot (design canvas)={links.penpot_url};Risk Register={links.risk_register};Repository={links.bitbucket_url};Board={links.jira_board_url}"
```

Rules: a url of `MISSING` (what `page-url` prints for an unpublished page) or an empty value is dropped automatically — the factory never ships a dead link, the next refresh fills it in. Omit a platform's labels entirely when it is disabled (`confluence_enabled = false` → no Confluence links); if NO platform is enabled, drop `-Refs` altogether. Labels may contain spaces; a URL containing a literal `;` must be passed as its own positional arg to `link-refs` instead of inside the `-Refs` string.

**Refresh, because documents arrive AFTER the stories.** Stories are created at Phase 2.5, but the spec publishes at Phase 3 and the design docs + visual prototype at Step 4b.5. So after each publishing milestone, refresh the whole project in ONE call — `link-refs` REPLACES the block in place (idempotent; the rest of the description, INCLUDING edits a human made in Jira, is untouched):

```
powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} link-refs "project={jira_project_key}" -Refs "{refs_spec}"
```

| Refresh after | Links it adds |
|---|---|
| Phase 2.5 (epics + stories created) | Requirements, Product Plan, Risk Register, Board |
| Phase 3 (spec approved + published) | Technical Specification |
| Step 4b.5 (design published + prototype artifact) | the three Design pages, **Visual Prototype**, Penpot |
| First Phase 4 push (the repo now exists) | Repository |
| Step 4g.7 / Phase 5 (guides + dashboards) | User Guide, Dashboards |
| Backlog addition (change request) | re-run after the delta documents republish |

Scope the JQL tighter when only part of the board needs it (`"project={KEY} AND status != Done"`, or a comma-separated key list). Per-issue extras are welcome on top of the shared spec — a QA bug adds `Test Run Results={url}`, a deployed slice's story adds `Environments and Access={url}` — since `link-refs` takes any number of `Label=url` pairs.

---

## Workspace Provisioning — UP FRONT, all platforms  *(as soon as the project identity is known)*

**As soon as you have the project idea — the slug + key — provision the workspace/space/project in EVERY enabled platform at once**, rather than lazily creating each one in a later phase. Do this the moment the name is confirmed (end of Phase 1.5 / Checkpoint #2); the Confluence space specifically is created one step earlier (Phase 1 / Checkpoint #1) for the review flow and simply re-ensured here. Derive ONE key (`{KEY}`, e.g. `pulse` -> `PULSE`) and use it everywhere. Every call is idempotent, so this is safe on resume. Skip any platform disabled at its pre-flight.

| Platform | Provision command (container only) | Filled in later by |
|---|---|---|
| Jira | `ensure-workflow` (site-level, once) → `ensure-project "{name}" {KEY}` (company-managed, scheme attached) → `ensure-fields {KEY}` (creates the 3 card fields **and adds them to the project's screens**) → `setup-board {KEY}` (maps the 9 factory statuses to board columns in order: Parked · To Do · Ready for Development · Human Review · In Development · Code Review · QA Review · PM Review · Done) | Phase 2.5 — epics/stories into the backlog (after story approval) |
| Confluence | `confluence.ps1 ensure-space "{name}" {KEY}` | each checkpoint's `ensure-page` |
| Bitbucket | `bitbucket.ps1 ensure-project "{name}" {KEY}` | first Phase 4 push creates the REPO (needs code) |
| Grafana | `grafana.ps1 app-dashboard {name}` (folder "Project - {name}" + app + pipeline dashboards) | telemetry events throughout; re-run at Phase 5 |
| Penpot | `penpot.ps1 ensure-project "{name}"` | Step 4b publishes the design docs |

Then push `run_start` telemetry. Record the returned URLs/ids in `state.json` (`confluence_space_url`, `penpot_url`, `grafana_dashboard_url`, `bitbucket_url` once the repo exists).

**First time on a Jira site only:** paste the `ensure-fields` ids into `.claude/jira/config.local.ps1` as `JIRA_FIELD_EXPTOKEN` / `JIRA_FIELD_RTM` / `JIRA_FIELD_SOURCE` so `create-story` / `create-task` populate the card fields (Expected Tokens / RTM Tag / Source) on creation; any issues created before the ids were wired need a one-time value backfill (PUT `customfield_*`). On later projects the fields already exist and populate automatically. `ensure-fields` (screen association) and `setup-board` re-run harmlessly (idempotent).

**No per-project container (shared or deploy-time), so NOT provisioned here:**
- **PostHog** — one shared Cloud project + the publishable `phc_` key; events are distinguished by app, no per-project project to create.
- **Unleash** — one OSS project; the project's `ff_*` flags are created in Phase 4 *after* the approved product plan names them (they can't exist before the plan).
- **minikube namespaces** `{name}-{dev|qa|uat|prod}` — created by the first deploy (Step 4c), since a namespace only matters once there's an artifact to deploy.

Later phases REUSE these containers (their `ensure-*` / `app-dashboard` calls become idempotent no-ops) — they fill the containers with content, they no longer create them.

---

## PHASE 1 — Requirements Interview

The user gives only a high-level idea — requirements are gathered here, by interview, before anything else is decided. The researcher subagent cannot talk to the user directly, so YOU relay: it generates questions, you ask the user, you feed the answers back.

Read the full contents of `.claude/agents/requirements-researcher.md`.

1. **Interview loop (max 3 rounds):** spawn the researcher with:
   ```
   MODE: QUESTIONS
   IDEA: $ARGUMENTS
   ROUND: {n}
   INTERVIEW TRANSCRIPT: {all Q&A so far, empty on round 1}
   ```
   - If it returns `NO_MORE_QUESTIONS` → exit the loop.
   - Otherwise present its questions to the user **verbatim, including each question's default**, and say: "Answer any or all — reply **defaults** to accept the suggested defaults for whatever you skip, or **enough** to end the interview now."
   - Append the user's answers to the transcript. **defaults** → record every open question as answered by its default. **enough** → exit the loop immediately.
   - After round 3, exit the loop regardless.

2. **Synthesize:** spawn the researcher with `MODE: SYNTHESIZE`, the idea, and the full transcript. It returns the REQUIREMENTS DOCUMENT (goal, personas, epics with FRs, NFRs, out-of-scope, assumptions, risks).

### ⏸️ APPROVAL CHECKPOINT #1

Present the requirements document to the user, calling out the **Assumptions** section explicitly (these are the answers it filled in for them).

Ask:
> "Do these **requirements** capture what you want built?
> Type **yes** to proceed to tech analysis, or correct anything — especially the assumptions."

Wait for response.
- If **yes** → proceed to Phase 1.5
- If feedback given → append the feedback to the transcript and re-run SYNTHESIZE. Loop until approved.

**Store approved value as:** requirements (full document text) — persist it and the transcript to `state.json`.

---

## PHASE 1.5 — Idea Analysis

Read the full contents of `.claude/agents/idea-analyzer.md`.

Spawn a subagent with those instructions. Pass the following context:

```
IDEA: $ARGUMENTS
REQUIREMENTS: {requirements}
```

The subagent must return a structured analysis with:
- **Project Type**: web app / REST API / CLI tool / mobile app / desktop app / library / other
- **Recommended Tech Stack**: one choice per layer (language, framework, database, hosting) with a one-line justification for each
- **Core Features**: bulleted list of features extracted from the idea
- **Complexity**: Small (1-3 days) / Medium (1-2 weeks) / Large (2-4 weeks)
- **Suggested Project Name**: lowercase-hyphenated slug

### ⏸️ APPROVAL CHECKPOINT #2

Present the analysis output clearly formatted to the user.

Ask:
> "Does this **tech stack and direction** look right?
> Type **yes** to proceed to story writing, or describe what you want to change."

Wait for response.
- If **yes** → proceed to Phase 2
- If feedback given → re-run the idea-analyzer subagent with the original idea AND the user's feedback. Loop until user approves.

**Store approved values as:** project_name, project_type, tech_stack, features_list.

---

## PHASE 1.6 — Risk Analysis

Requirements and direction are approved — before planning, identify what could go wrong so the plan is risk-informed. Read `.claude/agents/risk-analyzer.md` and spawn it with:

```
MODE: INITIAL
REQUIREMENTS: {requirements}
PROJECT ANALYSIS: <the approved analysis from Phase 1.5>
OUTPUT DIRECTORY: output/{project_name}/   (may not exist yet - fine)
```

It returns the **Risk Register**: business / technical / delivery / security / operational / compliance risks, each scored (L×I), FR-traced, with a response (Mitigate/Monitor/Accept/Avoid) + owner + early warning, plus a mermaid risk-matrix quadrant. Then:

1. Write it to `output/{project_name}/.factory/risk-register.md` (create the dir if needed) — this is a **living document**: DELTA passes (change requests) and REFRESH passes (each retrospective cycle) update it in place, ids never renumber.
2. Publish *(skip if `confluence_enabled = false`; re-publish after every later update)*:
   ```
   powershell -File .claude/confluence/confluence.ps1 ensure-page {jira_project_key} "Risk Register" output/{project_name}/.factory/risk-register.md
   ```
   (On a fresh run the Confluence space may not exist until Phase 2.5 — then defer this publish to right after `ensure-space` there.)
3. Push `grafana.ps1 event {project_name} risk_analysis mode=initial open={n} high={h}` *(if grafana enabled)*.
4. **No separate approval gate** — the register's "Needs HUMAN decision" block (High risks + open compliance questions) is presented WITH the product plan at Checkpoint #3, so approving the plan is informed risk acceptance.
5. Pass the register onward: the product-manager (Phase 1.7) receives it as `RISK REGISTER`; the spec-writer (Phase 3) receives it too (mitigations become constraints/NFRs); the coordinator's QA-focus lines should reflect High risks.

---

## PHASE 1.7 — Product Planning

**Delivery questions (ask FIRST, together):**

> "Two delivery choices for **{project_name}**:
> 1. Feature flagging (runtime `ff_*` toggles with targeted/gradual releases via Unleash)? **yes** / **no** / **recommend** (the product manager decides and justifies)
> 2. Team size — how many developer/QA agent pairs may work in parallel per wave? (**2** recommended; every project is built as vertical slices in waves regardless)"

Store the answers as `feature_flags` (`enabled` / `disabled` / the PM's decision when `recommend`) and `pool_size` (the wave cap N, default 2 — **changeable at any time mid-run**, see "Dynamic Team Size": increases apply immediately, decreases at the next wave). Persist both to `state.json`. Delivery structure is ALWAYS waves — flags only decide release semantics: flagged slices deploy dark and are released by flag flips; unflagged slices are live the moment their wave deploys.

Read the full contents of `.claude/agents/product-manager.md`.

Spawn a subagent with those instructions. Pass the following context:

```
IDEA: $ARGUMENTS
REQUIREMENTS: {requirements}
PROJECT ANALYSIS: <the approved analysis output from Phase 1.5>
RISK REGISTER: <the Phase 1.6 register - plan around the High risks: mitigations become plan items, risky features get flags/later waves>
FEATURE FLAGGING: enabled | disabled | recommend
```

The subagent must return the PRODUCT PLAN:
- **Feature Priorities** — every feature rated P0 / P1 / P2 with a one-line rationale (P2 = deliberate backlog, not part of the initial release slice)
- **Feature Flags** — only when flagging is enabled (or the PM recommends it under `recommend`): which features ship behind `ff_*` flags, default state, launch targeting, removal criteria. When disabled/recommended-against: the section is one line, `Feature flags: none — <reason>`
- **End-to-End Feature Breakdown** — per P0/P1 feature: user surface, API/backend, data, integrations, dependencies, and a `Promotion focus` line (what QA must prove in the qa env; what the PM judges in uat) — every slice must be independently promotable through dev → review → qa → uat → prod
- **Release Slicing** — the Release 1 cut line and dependency-sorted build order

If the answer was `recommend`, resolve `feature_flags` from the approved plan (flags present → `enabled`, none → `disabled`) and update `state.json`.

### ⏸️ APPROVAL CHECKPOINT #3

Present the product plan to the user, **followed by the Risk Register's "Needs HUMAN decision" block** (High risks + open compliance questions from Phase 1.6) — approving the plan is informed risk acceptance.

Ask:
> "This is the **product plan** — priorities, feature flags, and the Release 1 cut line — plus the **top risks needing your decision**.
> Type **yes** to proceed to story writing, or change any priority, flag, slice, or risk response."

Wait for response.
- If **yes** → proceed to Phase 2
- If feedback given → re-run the product-manager with all context plus feedback. Loop until approved.

**Store approved value as:** product_plan (full text) — persist to `state.json` (`product_plan`, `approvals.product`). Downstream rules it creates:
- story-writer takes its Priority values from the plan (P0/P1/P2 — no independent MVP judgment)
- Phase 2.5 marks **P0 and P1** stories as Release 1 (they are what the Human Review gate covers first); P2 stories are created in Jira too but sit lower in the backlog, unauthorized, until the human pulls them
- spec-writer must design the runtime feature-flag mechanism and include the plan's flag table

---

## PHASE 2 — Story Writing

Read the full contents of `.claude/agents/story-writer.md`.

Spawn a subagent with those instructions. Pass the following context:

```
IDEA: $ARGUMENTS
REQUIREMENTS: {requirements}
PRODUCT PLAN: {product_plan}
PROJECT TYPE: {project_type}
TECH STACK: {tech_stack}
CORE FEATURES: {features_list}
```

Story priorities come FROM THE PRODUCT PLAN (`Priority: P0 | P1 | P2`) — the story-writer exercises no independent priority judgment. P2 features still get stories (they seed the backlog).

The subagent must return user stories in this exact format:

```
Story [N]: [Short Title]
As a [type of user], I want [to do something] so that [I get this benefit].

Acceptance Criteria:
- [ ] Criterion 1
- [ ] Criterion 2
- [ ] Criterion 3

Priority: P0 | P1 | P2   (from the product plan)
[Flag: ff_name — only when the product plan flags this feature]
```

Group stories by priority. Every core feature and every FR in the requirements document must have at least one story (each story carries a `Covers: FR-x.y` line), and the output ends with an `── EPICS ──` block mapping every story to one of the requirements document's epics.

### ⏸️ APPROVAL CHECKPOINT #4

Present all user stories clearly to the user.

Ask:
> "Do these **user stories** capture everything you want?
> Type **yes** to proceed to spec writing, or describe what to add, remove, or change."

Wait for response.
- If **yes** → proceed to Phase 3
- If feedback given → re-run story-writer with all context plus user feedback. Loop until approved.

**Store approved values as:** user_stories (full text, including the EPICS block).

---

## PHASE 2.5 — Jira Sync: Epics & Stories  *(skip entirely if `jira_enabled = false`)*

Now that stories are approved, create the Agile artifacts in Jira. Tell the user: "Creating the Jira workspace — project, epics, and the stories in this project's backlog..."

0. **Create this project's Jira workspace.** Derive a short project key from `{project_name}` (uppercase initials/letters, 2-10 chars, must start with a letter — e.g. `editorial-cms` → `ECMS`), then:
   ```
   powershell -File .claude/jira/jira.ps1 ensure-project "{project_name}" {KEY}
   ```
   It prints `CREATED {KEY}` or `EXISTS {KEY}` (idempotent — safe on resume). Store the key as `jira_project_key` (also in `state.json`) and pass `-Project {jira_project_key}` on EVERY jira.ps1 call from here on. If the printed key already belongs to an unrelated project (check with `project-exists` + the Jira UI if unsure), derive a different key and re-run. If creation fails for lack of permission, follow the fallback rule from the Jira Pre-flight.

   The project is **company-managed** by default and `ensure-project` auto-attached the SHARED site-level **"Software Factory Workflow"** (created once by the pre-flight's `ensure-workflow`) - all 10 statuses (`To Do → Ready for Development → Human Review → In Development → Code Review → QA Review → PM Review → Done` + `Return to Development` + `Parked`) are immediately valid transitions on every issue, **no per-project status setup**. Two board steps remain per project - columns are scripted, swimlanes are a one-time UI step (no REST API) - tell the user:
   - **Board columns**: run `jira.ps1 -Project {KEY} setup-board` (idempotent) — it maps the 10 factory statuses to board columns in order. **Then VERIFY it actually applied**, and say so to the user. This is not cosmetic: until the columns exist, the board falls back to Jira's default To Do/In Progress/Done and every unmapped status collapses into one column — so **Human Review and In Development become visually indistinguishable and the human-authorization gate is invisible**. The human is then looking at a pile of cards with no way to tell what is awaiting their decision. Only if `setup-board` fails, fall back to the manual route (*Board → ••• → Board settings → Columns*, drag the 10 statuses into place, ~2 min) and TELL the user it is required.
   - **Swimlanes**: *Board settings → Swimlanes → base on **Epics*** (one always-present lane per epic).
   Then ensure the **custom fields** (idempotent; prints `JIRA_FIELD_*` ids for `config.local.ps1`):
   ```
   powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} ensure-fields
   ```
   The user adds the three fields to the Story/Task screens once; until then the **labels** (`size-*`, `FR-*`, `factory-ai-generated`/`factory-manual`) carry the same data and drive every gate. *(Legacy: `JIRA_PROJECT_STYLE=team` restores team-managed projects - then per-project `ensure-status` applies, with its MANUAL column caveats.)*

1. **Create the Epics from the story-writer's `── EPICS ──` block** (which carries the requirements document's epic themes). Do not re-cluster — only fall back to your own grouping if the block is missing. For each epic:
   ```
   powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} -Agent story-writer create-epic "<Epic Name>" "<one-line theme description>" -Refs "{refs_spec}"
   ```
   Record the printed key as `epic_key` for that group.

2. **Create a Story ticket for every user story**, linked to its epic, **labeled with the requirement(s) it covers** (`-Fr` from the story's `Covers: FR-x.y` line — this is what makes the RTM and `labels = "FR-1.1"` queries work):
   ```
   powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} -Agent story-writer create-story "Story N: <title>" "<As a... I want... so that...\n\nAcceptance Criteria:\n- ...>" <epic_key> -Fr "FR-x.y,FR-x.z" -Size {S|M|L|XL} -Refs "{refs_spec}"
   ```
   `-Refs` is what makes **Jira the single navigation hub**: it stamps the story's description with clickable links to the Requirements/Product Plan pages, the board, and (after the Phase 3 / 4b.5 refreshes) the spec, the three design documents and the **UX visual prototype**. Build `{refs_spec}` from `state.json.links`, dropping anything not published yet — see "Cross-Platform Reference Links".
   `-Size` (from the product plan's per-feature Size) stamps a `size-*` label + a ballpark token estimate + best-effort Story Points, so the project's token budget can be rolled up and charted. Every factory-created story is **AI-generated** work, so `create-story` auto-adds the `factory-ai-generated` label (+ the `Source` field when configured) — the **gate the developer agent keys off** (it only picks up AI-generated items). A human adding a story they'll implement themselves passes `-Source Manual` (→ `factory-manual`), and the developer agent skips it. After all stories are created, push the estimate to Grafana for the burn-up chart *(skip if `grafana_enabled = false`)*:
   ```
   powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} estimate "project={jira_project_key} AND issuetype=Story"   # prints estimated_tokens=... sized=...
   powershell -File .claude/grafana/grafana.ps1 event {project_name} token_estimate total={estimated_tokens} sized={n}
   ```
   The per-project dashboard's Token-budget row then shows estimated vs actual (from `agent_run`), % consumed (red past 100%), remaining, and a burn-up trend. Re-push the estimate whenever a backlog addition changes scope.
   Build a mapping: `Story N -> JIRA-KEY`.

3. **Ready the Release 1 stories** — there is no sprint to create; a Kanban project has one continuous backlog and every story created above is already on the board. Once the stories are approved (Checkpoint), move the **P0 and P1 stories only** from To Do to **Ready for Development** (`-Agent story-writer`). P2 stories stay in **To Do** — created, visible, prioritized below the line, and never dispatched until a human pulls them up. Ready-for-Development stories advance to **Human Review** when the planning package completes (Step 4b.9), and ONLY the human moves them onward to In Development:
   ```
   powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} -Agent story-writer transition <STORY-KEY> "Ready for Development"
   ```
   (If the status isn't on the board yet — team-managed — it stays To Do; not blocking.)

4. **Persist the mapping** to `output/{project_name}/.jira/tickets.json` so status updates and re-runs stay in sync. Shape:
   ```json
   {
     "site": "<JIRA_SITE>", "projectKey": "<jira_project_key>",
     "epics": { "Epic Name": "KEY-1" },
     "stories": { "Story 1": "KEY-2", "Story 2": "KEY-3" }
   }
   ```
   `projectKey` is this project's OWN Jira project key — resume and later backlog additions read `jira_project_key` from here.

Report to the user: "Jira workspace created — project {jira_project_key} with {N} stories across {M} epics on the backlog ({R} in Release 1). Board: {links.jira_board_url}" (the URL from step 6).

5. **Confluence: create the project's space and publish the requirements** *(skip if `confluence_enabled = false`)*. Write the approved texts to files first (they also power resume): `output/{project_name}/.factory/requirements.md` (the approved requirements document) and `output/{project_name}/.factory/stories.md` (the approved stories incl. the EPICS block). Then:
   ```
   powershell -File .claude/confluence/confluence.ps1 ensure-space "{project_name}" {jira_project_key}
   powershell -File .claude/confluence/confluence.ps1 ensure-page {jira_project_key} "Requirements" output/{project_name}/.factory/requirements.md
   ```
   Also write the approved product plan to `output/{project_name}/.factory/product-plan.md` and publish it:
   ```
   powershell -File .claude/confluence/confluence.ps1 ensure-page {jira_project_key} "Product Plan" output/{project_name}/.factory/product-plan.md
   ```
   Epics, user stories, and sub-tasks are managed in JIRA ONLY — never publish them as Confluence pages (the stories.md file exists solely for pipeline state/resume).
   Capture the space URL pattern `{JIRA_SITE}/wiki/spaces/{jira_project_key}` as `confluence_space_url`.

6. **Reference links onto every card** *(skip if `jira_enabled = false`)*. Each `ensure-page` above printed the page URL — record them in `state.json.links` (`requirements`, `product_plan`, `risk_register`, plus `jira_board_url` = the line printed by `powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} board-url`; never build the board URL by hand, because company-managed boards live under `/jira/software/c/projects/` and need the board id, so a hand-built `.../projects/{KEY}/boards` is a 404), then stamp the block onto everything created so far (epics + stories, including the P2 backlog):
   ```
   powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} link-refs "project={jira_project_key}" -Refs "{refs_spec}"
   ```
   Stories created with `-Refs` in step 2 already carry it; this call is the safety net that also covers the epics and any issue created before a URL was known. It is idempotent — re-run it freely.

**Store as:** jira_project_key, jira_tickets (the mapping), confluence_space_url.

---

## PHASE 3 — Technical Specification

Read the full contents of `.claude/agents/spec-writer.md`.

Spawn a subagent with those instructions. Pass the following context:

```
IDEA: $ARGUMENTS
REQUIREMENTS: {requirements}
PRODUCT PLAN: {product_plan}
PROJECT NAME: {project_name}
PROJECT TYPE: {project_type}
TECH STACK: {tech_stack}
USER STORIES: {user_stories}
RISK REGISTER: <current .factory/risk-register.md - agent-owned mitigations become spec constraints (NFRs, guards, validation), cited by risk id>
```

The spec must honor the requirements document's NFRs and stay inside its scope boundaries. When `feature_flags = enabled` (skip the whole section otherwise — no flag plumbing in flag-less projects), it must also include a **Feature Flags** section: flags are served by the factory's shared **Unleash** server — spec the official `unleash-client` SDK (Node) reading `UNLEASH_URL` + `UNLEASH_API_TOKEN` env vars, flag names prefixed `{project_name}.` (e.g. `{project_name}.ff_page_composer`), backend guards on flagged routes/jobs, frontend receiving flag states from the backend (bootstrap/settings endpoint — never calling Unleash directly), and the HARD RULE that when `UNLEASH_URL` is unset every flag falls back to the product plan's Release 1 default so the app runs without the server (dev/CI/tests). Spec only what Release 1 builds (P0 + selected P1) — P2 features are out of this spec.

The subagent must produce a complete technical specification including:
- **Folder Structure**: full directory tree with file names
- **Data Models / Database Schema**: all entities, fields, types, relationships
- **API Endpoints**: method, path, request body, response body (if applicable)
- **Component Architecture**: component tree and responsibilities (if frontend)
- **Environment Variables**: full list with descriptions and example values
- **Dependencies**: all packages/libraries to install with versions
- **Development Setup**: step-by-step commands to get the project running locally

### ⏸️ APPROVAL CHECKPOINT #5

Present the full technical specification to the user.

Ask:
> "This is the complete **technical specification**.
> ⚠️ **No code will be written until you approve this.**
> Type **yes** to begin code generation, or describe what to change."

Wait for response.
- If **yes** → proceed to Phase 4
- If feedback given → re-run spec-writer with all context plus feedback. Loop until approved.

**Store approved values as:** tech_spec (full text), folder_structure, dependencies.

**Confluence** *(skip if `confluence_enabled = false`)*: write the approved spec to `output/{project_name}/.factory/spec.md`, then publish it:
```
powershell -File .claude/confluence/confluence.ps1 ensure-page {jira_project_key} "Technical Specification" output/{project_name}/.factory/spec.md
```
Record the printed URL as `links.spec`, then refresh every card so the spec is one click from any story *(skip if `jira_enabled = false`)*:
```
powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} link-refs "project={jira_project_key}" -Refs "{refs_spec}"
```

### Jira: break stories into Sub-tasks  *(skip if `jira_enabled = false`)*

The approved spec defines the concrete implementation work. For each story, create the **Sub-tasks** that will implement it (e.g. "Create User model", "Add POST /login route", "Build LoginForm component"):
```
powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} -Agent spec-writer create-subtask "<sub-task summary>" "<detail from spec>" <STORY-KEY> -Refs "{refs_spec}"
```
For **non-user-facing work that isn't a story** (cross-cutting infra, spikes, chores — e.g. "Set up CI pipeline", "OpenAPI doc substrate"), create a standalone **Task** under the relevant Epic (its own sub-tasks attach with `create-subtask <...> <TASK-KEY>`):
```
powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} -Agent spec-writer create-task "<task summary>" "<detail>" <EPIC-KEY> -Refs "{refs_spec}"
```
The issue hierarchy is **Epic → (Story | Task) → Sub-task**, exactly the standard Jira model. Nothing to activate — a Kanban board is always live; the sub-tasks appear under their stories the moment they are created.

Report: "{N} sub-tasks created across {M} stories — backlog ready."

---

## PHASE 4 — Project Generation

Create the output directory: `output/{project_name}/`

**Version control (the orchestrator runs these itself — not the agents):** initialize a repo before any code is generated:
```
git -C output/{project_name} init
```
(Skip if `.git` already exists — resume or change-request mode.) Then after EACH step below completes, commit that step's work:
```
git -C output/{project_name} add -A
git -C output/{project_name} commit -m "<message>"
```
Commit messages (include Jira story keys when `jira_enabled`, story numbers otherwise):
- after 4a: `factory: scaffold {project_name}`
- after 4b: `factory: ux design — design system, wireframes, user flows`
- after 4c: `factory: foundation slice — <scope> + observability + deploy artifacts`
- after each wave in 4d: `factory: wave {W} — <slice KEYS/titles>`
- during slice fixes: `factory: wave {W} fix — <slice KEY> attempt {n}`
- after 4e: `factory: security scan — <PASS|FAIL: n critical, m high>`
- during 4g: `factory: fix attempt {n} — <KEYS/findings>`
- after 4g.5: `factory: deploy refresh — envs dev..prod tag={sha}`
- after Phase 5: `factory: build complete — validation <X/Y> criteria passing`

Run the two git commands sequentially (PowerShell 5.1 has no `&&`). If a commit fails because there is nothing to stage, continue silently.

**Continuous publishing + PR-per-wave** *(skip if `bitbucket_enabled = false`)*: the Bitbucket repo is created at the FIRST Phase 4 commit, not at Step 4h. After the 4a scaffold commit (on master): `bitbucket.ps1 ensure-project "{project_name}" {jira_project_key}`, then `bitbucket.ps1 push output/{project_name} {project_name} master` (creates the private repo on first push), then `bitbucket.ps1 enable-pipelines {project_name}` (a 403 here is a known granular-API-token gap — tell the user to toggle Pipelines once in the repo UI; never block). From then on, work reaches master ONLY through **STORY-SCOPED pull requests** — one PR per completed story or standalone Task (per sub-task chunk when a story is sized L/XL), NEVER one bulk PR per wave. **PR SIZE BUDGET: a PR must stay under ~800 reviewable diff lines** (excluding lockfiles and generated files like migrations metadata); anything larger is split BEFORE it is opened. A wave-sized PR is unreviewable by the human the review gate exists for — pulse wave 0 shipped as one 7,133-line PR (~100+ pages) and the human rightly refused it. Mechanics: each wave still builds on its `wave/{W}` branch (one shared working tree — per-story branches are impossible with parallel developers), and PRs are ROLLING: commit ONLY the completed story's owned files, open the PR `wave/{W}` → master (because the previous PR already merged, the new PR contains just this story's delta), review, merge, next. **Keep AT MOST ONE PR open per project at a time** — completions queue behind the open PR; never stack two stories into one diff. The PR **merge** is what lands work on master. Non-wave commits that aren't under review — the 4a scaffold, post-merge fix commits (4g), and doc commits — commit to **master** and push master directly. Never push wave work straight to master; let the PR merge do it. Step 4h then reduces to: final completion commit on master + a last push + verifying `bitbucket_url` in `state.json`. *(If `bitbucket_enabled = false`: no branches/PRs — commit straight to master as the pre-PR factory did.)*

Inform the user: "Approved. Starting code generation — foundation first, then feature slices in waves of up to {pool_size}..."

**Jira board semantics during Phase 4 — the 8 stages** *(skip if `jira_enabled = false`)*: a story moves through the board as its slice moves through the pipeline — NOT all at once. Flow: `To Do → Ready for Development → Human Review → In Development → Code Review → QA Review → PM Review → Done`. Each transition carries `-Agent <who>`; each gate's **approve or reject is a comment** (`-Agent reviewer|qa|product-manager`) naming the verdict + the tag/PR.
- created (Phase 2.5) → **To Do** (orchestrator); approved → **Ready for Development** (`-Agent story-writer`)
- planning package complete (Step 4b.9) → **Human Review** (`-Agent coordinator`) — **the factory stops here**
- **HUMAN (only) moves the story → In Development** after reviewing the documents — this manual move is the build authorization; the factory NEVER performs it and only dispatches `factory-ai-generated` stories sitting In Development
- **Bugs are the sole exemption**: a Bug inherits authorization from the story/wave it was raised against — when its fix dispatches (bugs outrank new dev), the orchestrator moves the Bug → In Development (`-Agent coordinator`)
- build done + **PR opened** (branch built + dev-deployed) → **Code Review** (`-Agent coordinator`, comment linking the PR). The reviewer reviews the PR here: `APPROVED` → merge + promote qa; `CHANGES_REQUESTED` → **Return to Development** with the reject comment (the HUMAN authorizes the rework by moving it to In Development; the dev then fixes on the same branch).
- merged + promoted to **qa** → **QA Review** (`-Agent qa`). QA verifies; pass → promote uat; fail → **Return to Development** (comment).
- promoted to **uat** → **PM Review** (`-Agent product-manager`). PM verifies; approve → promote prod; reject → **Return to Development** (comment).
- promoted to **prod** (PM approved) → **Done** (`-Agent qa`)
- **REJECTED at any gate → `Return to Development`** (never straight back to In Development). The reviewer's `CHANGES_REQUESTED`, a QA failure, and a PM `UAT_REJECTED` all land the story here with the rejecting agent's comment, so the board always shows WHY work came back.
  - **This lane is AUTO-DISPATCHED and outranks everything.** The factory picks up rework itself — the human never drags these cards. **Dispatch order every wave: (1) `Return to Development`, (2) open Bugs, (3) new development.** Rework beats bug-fixing beats new work, because a story that has already consumed a build + a review round is the most expensive thing to leave unfinished, and half-finished work blocks its slice's promotion.
  - Mechanics: the coordinator moves the story `Return to Development` → **In Development** (`-Agent coordinator`) and dispatches its developer immediately, carrying the rejecting agent's findings. This is the second transition into In Development the factory may perform (the other being a Bug fix); first-build authorization still belongs to the human at the Human Review gate.
  - The 2-attempt fix budget applies as normal from the moment it is picked up. Budget exhausted → **Parked** (the human decision queue) — that, not this lane, is where the factory stops and asks.
- parked (any gate's fix budget exhausted, OR the token-budget guard tripped) → **Parked** (`-Agent coordinator`, comment naming the gate/reason). Parked is the **human decision queue**: the factory NEVER dispatches from it and never moves a card out of it — **unparking is the human moving the card to In Development** — in Jira or under **Your moves** in the Factory Console (the human is the authorizer), which makes it dispatchable again.
- **Manual** items (`factory-manual`) are NEVER auto-transitioned or worked by the developer — humans own them.
- If a status isn't on the team-managed board yet (Phase 2.5 printed `MANUAL`), the story stays in its last valid status and the stage **comments** carry the state; the build is NOT blocked. Adding the columns (and swimlanes-by-Epic) in the UI lights up the full board.

**Unleash: create this project's flags** *(skip entirely if `feature_flags = disabled` or the plan's flag table is empty)*:

1. Verify the server now (first flagged project of the session): `powershell -ExecutionPolicy Bypass -File .claude/unleash/unleash.ps1 test`
   - If it errors, ask the user:
     > "This project uses feature flags but the Unleash server isn't ready. Reply **install** to install it now (`cicd.ps1 flags` — needs the cluster), or **skip flags** to build without a flag server (the app hardcodes the plan's Release 1 defaults)."
     - **install** → run `powershell -File .claude/cicd/cicd.ps1 flags`, write the two `$env:` lines it prints into `.claude/unleash/config.local.ps1`, re-run `test`.
     - **skip flags** → set `feature_flags = disabled` in `state.json` and skip this step; a missing flag server NEVER blocks the pipeline.
2. For every flag in the approved product plan's flag table, create it with its Release 1 default (idempotent — safe on resume):
```
powershell -File .claude/unleash/unleash.ps1 ensure-flag {project_name} {ff_name} "<feature: one-line from the plan>" {on|off}
```
Targeted-release refinement (segments, user targeting, rollout percentages beyond the default) happens later in the Unleash UI by humans — the factory only creates flags and defaults.

3. **Push the flag snapshot to Grafana** *(skip if `grafana_enabled = false`)*: run `powershell -File .claude/unleash/unleash.ps1 snapshot {project_name}` and relay its lines as Loki events — one `flag_state` event per `flag=` line (append `target=<launch targeting from the plan's flag table>`), then the summary:
```
powershell -File .claude/grafana/grafana.ps1 event {project_name} flag_state flag={name} env={env} state={on|off} rollout={pct} target={targeting}
powershell -File .claude/grafana/grafana.ps1 event {project_name} flags total={N} on={X} off={Y}
```

Run the following steps in order. Each step reads its agent instruction file and receives full context.

---

### Step 4a — Project Bootstrapper

Read `.claude/agents/project-bootstrapper.md`. Spawn subagent with full context:

```
PROJECT NAME: {project_name}
TECH STACK: {tech_stack}
FOLDER STRUCTURE: {folder_structure}
DEPENDENCIES: {dependencies}
USER STORIES: {user_stories}
REQUIREMENTS: {requirements}
OUTPUT DIRECTORY: output/{project_name}/
```

This agent must:
- Create every folder and placeholder file defined in the spec's folder structure
- Write `output/{project_name}/docs/requirements.md` — the approved requirements document, verbatim
- Write `output/{project_name}/CLAUDE.md` documenting the project
- Write `output/{project_name}/README.md` with setup and run instructions
- Write all config files (package.json / pyproject.toml / go.mod / etc.)
- Write `.env.example` with all required environment variables
- Write `.gitignore` appropriate for the tech stack
- Do NOT write any application logic yet

Report: "Bootstrapper complete — folder structure and config files created."

---

### Step 4b — UX Designer (must precede all slices)

Read `.claude/agents/ux-designer.md`. Spawn subagent with full context:

```
PROJECT NAME: {project_name}
PROJECT DESCRIPTION: <one line, from the approved analysis>
TECH STACK: {tech_stack}
TECH SPEC: {tech_spec}
USER STORIES: {user_stories}
OUTPUT DIRECTORY: output/{project_name}/
```

**If the project has no frontend (pure API / CLI / library), skip this step entirely.**

This agent must:
- Work to a senior-product-designer bar: research-first (domain, audience, comparable products), a deliberate modern visual direction (trends applied only where they improve UX), personality-driven typography & color — never generic defaults
- Write `design/design-system.md` (design rationale + visual direction + a **Design Decisions & Assumptions** block for silent inputs the human confirms at the 4b.9 gate; a personality-driven typeface with a system-font fallback stack; semantic color tokens with AA-verified hex values; type scale, spacing, motion tokens, component specs with all states)
- Write `design/wireframes.md` (ASCII wireframe + component inventory + interaction notes + responsive behavior per page, mapped to stories)
- Write `design/user-flows.md` (one flow per story including failure branches, each rendered as a Mermaid flowchart, plus a story→flow→page→component traceability table)
- Write design documents ONLY — never application code, styles, or config

Report: "UX design complete — {visual style}; {N} pages, {N} components, {N} flows, {N} assumptions logged." (or "Skipped — no frontend to design.")

**Confluence** *(skip if `confluence_enabled = false` or the step was skipped)*: publish the design docs:
```
powershell -File .claude/confluence/confluence.ps1 ensure-page {jira_project_key} "Design - Design System" output/{project_name}/design/design-system.md
powershell -File .claude/confluence/confluence.ps1 ensure-page {jira_project_key} "Design - Wireframes" output/{project_name}/design/wireframes.md
powershell -File .claude/confluence/confluence.ps1 ensure-page {jira_project_key} "Design - User Flows" output/{project_name}/design/user-flows.md
```

**Penpot** *(skip if `penpot_enabled = false` or the step was skipped)*: publish the same documents to the project's own Penpot project — the design tool where humans iterate (idempotent; re-runs update the factory boards in place; failures never gate the build):
```
powershell -File .claude/penpot/penpot.ps1 ensure-project "{project_name}"
powershell -File .claude/penpot/penpot.ps1 publish "{project_name}" "Design System" output/{project_name}/design/design-system.md
powershell -File .claude/penpot/penpot.ps1 publish "{project_name}" "Wireframes" output/{project_name}/design/wireframes.md
powershell -File .claude/penpot/penpot.ps1 publish "{project_name}" "User Flows" output/{project_name}/design/user-flows.md
```
Record the URL from `penpot.ps1 url "{project_name}"` as `penpot_url` in `state.json` and list it in the Phase 5 report.

**Visual sign-off preview** *(always -- the human approves the LOOK, not only the docs)*: the ux-designer also wrote `output/{project_name}/design/preview.html`, a self-contained faithful render of the design system + every wireframe screen. Publish it as a **Claude Artifact** (theme-aware, shareable) so the human can approve the visual direction before any UI is built, and record the URL as `design_preview_url` in `state.json`:
- Publish `output/{project_name}/design/preview.html` via the Artifact tool (title `"{project_name} -- Visual Prototype"`, a product-appropriate favicon). On a later backlog addition, re-publish the SAME artifact (pass its stored `url`) so the link stays stable.
- If Artifacts are unavailable, fall back to serving the file locally and record the local path/URL instead -- never a gate.
`design/preview.html` is committed with the 4b design commit (so it ships in the repo and is pushed to Bitbucket).

**Reference links — put the design in reach from the board** *(skip if `jira_enabled = false`)*: record the three design page URLs (`links.design_system`, `links.wireframes`, `links.user_flows`), the Penpot project URL (`links.penpot_url`) and the prototype artifact URL (`links.design_preview_url`) in `state.json`, then refresh every card — this is the refresh that matters most, because the human is about to review the planning package at 4b.9 FROM the Jira board:
```
powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} link-refs "project={jira_project_key}" -Refs "{refs_spec}"
```

---

### Step 4b.9 — HUMAN REVIEW gate (the control mechanism — nothing is built without your move)

The full planning package now exists. Hand control to the human *(if `jira_enabled = false`, replicate this as a plain chat confirmation listing the same documents and the stories, and wait)*:

1. Move every story this planning package covers from Ready for Development → **Human Review** (`-Agent coordinator`, one comment on each naming the review package). On the initial build that is the Release 1 set (P0+P1); on a change request it is only the new/changed stories.
2. Present the **review package** — links/paths to everything the human said they want to review (**every story card in Human Review also carries these same links in its description**, so the human can review straight from the board):
   - **Requirements** (+ interview assumptions) — Confluence "Requirements" / `.factory/requirements.md`
   - **Research / analysis** — the approved Phase 1.5 direction
   - **Release planning** — product plan (priorities, flags, cut line, slice graph) + the backlog scope this package covers
   - **Architecture / technical documents** — Confluence "Technical Specification" (+ "Architecture & Diagrams" when present)
   - **UI/UX** — the three design docs (Confluence + Penpot) PLUS the rendered **Visual Prototype** ({design_preview_url}) - the human approves the actual look here, before authorizing any build
   - **Risk Register** — the High risks + open questions
3. Tell the user exactly:
   > "All planning documents are ready for your review (links above). Stories are now in **Human Review**. **I will not build anything you haven't authorized: move each story you approve to `In Development`** (drag it in Jira, or use **Your moves** in the Factory Console) — that move is the build authorization. Move at least the FOUNDATION story to start wave 0. Reply **ready** when you've moved your first batch (or tell me what to change in the documents first)."
3.5. **Ping Slack** *(skip if `slack_enabled = false`)* - this is the single most important ping in the pipeline, because the run is fully stopped until the human acts:
   ```
   powershell -File .claude/slack/slack.ps1 ask "Planning package for {project_name} is ready. Review the documents, then MOVE each story you authorize onto In Development, on the Jira board or in the Factory Console. Reply 'ready' once you have moved your first batch." -Title "{project_name} - Human Review gate" -Context "Step 4b.9 - nothing is built until you authorize it" -Options "ready | or tell me what to change" -Links "{refs_spec};Board={links.jira_board_url}" -TimeoutSec 540 -Mention
   ```
   `REPLY: ready` is equivalent to the human typing **ready** - and you STILL verify the board with `jira.ps1 search` before dispatching anything. **A Slack reply NEVER moves a story into In Development and never substitutes for the board.** `TIMEOUT`/`UNAVAILABLE` -> keep waiting.
4. **WAIT.** On **ready**, verify via the board (`jira.ps1 search`) which stories sit in **In Development** — those (and ONLY those, `factory-ai-generated` ones) are dispatchable. Stories still in Human Review are untouchable. Document feedback instead → route it to the owning planning agent (requirements/PM/spec/ux), re-publish, re-present.
5. This gate applies **once per planning pass** — the initial build (after 4b), and again after each change request's delta spec/design. It is NOT a periodic or calendar event: between passes, newly unblocked stories the human already authorized do NOT re-gate, but any story still in Human Review stays untouchable until the human moves it. P2/backlog stories never left To Do and are not part of any pass until a human pulls them into one.

---

### Step 4c — Foundation Slice (wave 0 — sequential, flag-less)

The foundation is the substrate every feature slice rides on. Build and deploy it BEFORE any parallel work.

1. Read `.claude/agents/coordinator.md`. Spawn it with the product plan, stories, spec, Jira board state, `WAVE CAP: {pool_size}`, and empty wave history. Its wave-0 dispatch is the foundation slice (marked in the product plan): scaffold completion, schema core, auth/session/RBAC, app shell + navigation, settings, /health, **plus the OpenAPI/Swagger substrate** (`src/lib/openapi/{init,common,entities,registry,document}.ts` deriving responses from the ORM tables, the `GET /api/openapi.json` route, and the `/api-docs` reference page) that every later slice registers its endpoints into via a sibling `schema.ts`. See developer.md step 2.
2. **Verify the human authorized the foundation**: the foundation story must be sitting in **In Development** (moved there BY THE HUMAN at the 4b.9 gate — the factory never moves it). If it isn't, stop and ask the human to review the documents and move it. Then read `.claude/agents/developer.md`; spawn ONE developer with the foundation dispatch (scope, owned files = effectively the repo core, contract, spec, design directory).
3. **Observability** *(skip if `grafana_enabled = false`)*: read `.claude/agents/observability-builder.md`, spawn it as today — `GET /health`, Prometheus `GET /metrics` with the canonical `http_requests_total` + `http_request_duration_seconds` (job label = `{project_name}`, the dashboard contract), JSON request logs, `monitoring/` folder; verify both endpoints by starting then stopping the app.
4. **Integration gate**: `npx tsc --noEmit` **AND the real production build** (`npm run build` / stack equivalent) + whatever tests exist must be green. **`tsc` alone is NOT sufficient** — it does not run framework-specific build steps, so it silently passes code the build rejects (Next.js route type-checking, page-data collection, bundler resolution). Any module that only fails under the real build — a comment-only scaffold file that is not a valid ES module, an import that executes side effects at load, a config the framework rewrites — is invisible to `tsc` and will surface for the first time inside the Docker build, after the wave looks green. Build the foundation on its own branch (`git -C output/{project_name} checkout -B wave/0 master`) and commit there (`factory: foundation slice — ...`) — master receives it only via the merged PR (step 6a).
5. **Deploy artifacts + wave-0 DEV deploy** *(skip if `deploy_enabled = false`)*: read `.claude/agents/cicd-deployer.md`, spawn it — it writes `deploy/Dockerfile`, `deploy/k8s/` with the MULTI-ENV placeholders (`__NS__`, `__TAG__`, `__UNLEASH_ENV__`, `__PROMJOB__`), `bitbucket-pipelines.yml`, then drives `cicd.ps1 start → build → deploy {project} dev → smoke {project} dev → monitor`. Record tag + access in `state.json`. A failed deploy follows the standard policy (bug via `-Agent cicd-deployer`, never blocks) — but WAVES PAUSE their env-promotion stages until a deploy succeeds (build gates still run).
6. **Foundation rides the same promotion pipeline as every slice** *(each stage skipped if `deploy_enabled = false` — gates then run against local checks only)*:
   a. **Review (PR-gated, STORY-SCOPED)**: the foundation is several stories, so it ships as a SEQUENCE of story-scoped PRs on `wave/0` — never one slice-sized PR (see "PR SIZE BUDGET" in the Phase 4 preamble). Per completed story: gate → commit ONLY that story's files → `bitbucket.ps1 push output/{project_name} {slug} wave/0` → `create-pr {slug} wave/0 master "<KEY>: <story title>" "..."` (delta-only, since the prior PR merged) → move THAT story → **Code Review** (`-Agent coordinator`, comment naming the PR) → spawn `reviewer` with the **PR + its diff** (`bitbucket.ps1 pr-diff {slug} {prId} > .factory/reviews/pr-{prId}.diff`). `CHANGES_REQUESTED` → post findings to the PR (`comment-pr`), route to the foundation developer (2-attempt budget), fix on the same branch, re-push (the PR updates), re-gate, re-review. `APPROVED` → `approve-pr` + `merge-pr {slug} {prId} merge_commit` → next story. After the LAST story's PR merges, rebuild from merged master and redeploy dev (that SHA is the wave-0 artifact). Store reviews at `.factory/reviews/wave-0-<KEY>.md`. *(if `bitbucket_enabled = false`: no PRs — review each story's local diff and commit to master per story.)*
   b. **Promote to qa** (`cicd.ps1 promote {project} qa` + `smoke {project} qa`) → story → **QA Review** (`-Agent qa`) → QA agent verifies the foundation slice against the **qa env**. Failures → story → Return to Development (auto-dispatched, highest priority) -> developer → re-enter at dev → re-review → re-promote → re-QA.
   c. **Promote to uat** (+ smoke) → story → **PM Review** (`-Agent product-manager`) → re-run the full suite against uat, then spawn `product-manager` with `MODE: UAT_REVIEW` (wave 0). `UAT_REJECTED` → same developer routing.
   d. **Promote to prod** (+ smoke) → stories → **Done** (`-Agent qa`). Prod reads Unleash's `production` environment — flag flips there are HUMAN-ONLY, so flagged features arrive dark by construction.
7. Push events: `phase_complete phase=4c`, `wave_deployed wave=0 tag={sha} slices=foundation`, plus the per-stage events from the Grafana list (`review`, `promoted`, `uat`).
8. **Operations documentation** *(skip pieces whose integration is disabled)*: provision the project's Grafana folder NOW (`grafana.ps1 app-dashboard {project_name}` — idempotent; Phase 5 re-runs it) so dashboard links resolve, then write and publish two standing Confluence pages:
   - **"Environments and Access"** (`.factory/environments.md`): the four env namespaces with port-forward access commands + URLs, per-env app login (seed admin), per-env database access, the Unleash UI access + the project's flags, health/metrics endpoints, a currently-deployed table, and a header noting these are local-only credentials + the promotion flow in one line. Refresh whenever env facts change.
   - **"Monitoring and Observability"** (`.factory/monitoring.md`): what is monitored (canonical app metrics with per-env `job` labels, the full pipeline-event catalog, flag gauges, app logs) and exactly how to view each (dashboard links, copy-paste Explore queries for Prometheus and Loki, kubectl log commands, scrape architecture, a "no data" troubleshooting order).

Report: "Foundation live in prod — auth, shell, schema core (dev→review→qa→uat→prod all green); starting waves of up to {pool_size} slices."

---

### Dynamic Team Size — changing the developer count mid-run

`pool_size` is the wave cap. The human may change it **at any time** (in chat, or as a Slack reply), and the two directions are DELIBERATELY ASYMMETRIC:

| Change | Takes effect | Why |
|---|---|---|
| **INCREASE** (2 -> 4) | **IMMEDIATELY** — attempt a mid-wave top-up at once | spare capacity is wasted if it sits idle until a wave boundary |
| **DECREASE** (4 -> 2) | **NEXT WAVE** — in-flight developers always finish | killing a developer mid-slice orphans half-built code on the wave branch with no clean rollback, and its story would have to be parked for a human to untangle |

State: keep `pool_size` (effective NOW) and `pool_size_pending` (a requested decrease, applied at the next wave's step 1). Append every change to `pool_history` as `{at, from, to, effect}`.

**On an INCREASE — the mid-wave TOP-UP procedure:**
1. Set `pool_size = N_new` immediately and persist it.
2. `free_slots = pool_size - <developers currently building>`. If `free_slots <= 0`, nothing to do.
3. **If the wave is already past its BUILD phase** — every dispatched developer has returned and the wave is in the integration gate, code review, or promotion — do NOT extend it. A developer starting now would stall the entire wave behind one fresh build. The increase applies from the next wave; say so explicitly rather than silently doing nothing.
4. Otherwise spawn the coordinator in **`MODE: TOP-UP`** with the BOARD GLANCE, the product plan's dependency graph, the wave history, `FREE SLOTS: {n}`, and — critically — the **IN-FLIGHT SLICES with their exact `OWNS FILES` boundaries**. It returns up to `free_slots` extra slices whose boundaries do NOT intersect any in-flight one, or `NO_SAFE_TOPUP`.
5. Dispatch those developers exactly as in step 2. **They join the CURRENT wave** — same `wave/{W}` branch, same integration gate, same PR, same review round.

**Say these limits plainly rather than promising instant parallelism:**
- Extra capacity is only usable if a slice is genuinely READY: dependencies satisfied AND a file-ownership boundary that collides with nothing in flight. Otherwise it idles until the next wave. **`NO_SAFE_TOPUP` is a normal answer, not a failure.**
- The **Human Review gate still applies**: a top-up may only pick up `factory-ai-generated` stories the human has ALREADY moved to **In Development**. Extra capacity NEVER authorizes work.
- **Bugs still outrank new development**: while any bug is open, spare capacity goes to bug fixes, not new slices.
- Adding developers late in a wave lengthens that wave's gate — which is exactly what step 3 protects against.

**On a DECREASE:** record `pool_size_pending`, confirm to the human which in-flight slices will still finish, and change nothing else. **NEVER cancel, kill, or park a running developer to hit the new number** — the work is already on the branch and half a slice is worse than none.

### Step 4d — Wave Loop (repeat until `ALL_WAVES_COMPLETE`)

Each iteration = one wave. Push `wave_start wave={W}` at the top of each *(grafana events optional as always)*.

**1. Dispatch — rework first, then bugs, then new work; AI-generated only.** **Rework first, then bugs, then new work.** Before anything else check `Return to Development`: `jira.ps1 -Project {KEY} search "project={KEY} AND status='Return to Development'"`. Any story there is dispatched FIRST — move it to **In Development** (`-Agent coordinator`) and re-dispatch its developer with the rejecting agent's findings, before any bug or new slice is considered. **FIRST apply any pending team-size change**: if `pool_size_pending` is set, set `pool_size = pool_size_pending`, clear `pool_size_pending`, and note the new cap (see "Dynamic Team Size"). Use the resulting `pool_size` as this wave's `WAVE CAP`. Before anything else, check the board for open Bugs (anything not Done). **Open bugs outrank new development**: while any exist, the only dispatch permitted is their fixes — routed to the owning slice's developer with the bug's evidence and pinning test, then verified through the normal re-entry path (In Development → Code Review → QA Review, full suite green → bug Done). **Bugs are EXEMPT from the Human Review gate** — a Bug inherits authorization from the already-authorized story/wave it was raised against (fixing an authorized story's defect IS that story's work); when dispatching a bug fix, move the Bug → **In Development** (`-Agent coordinator`) — the one transition into In Development the factory may perform. Only with zero open bugs: fetch the **BOARD GLANCE** — a status-only view, NOT full descriptions: `jira.ps1 -Project {jira_project_key} search "project={jira_project_key} AND status != Done" 500` (one line per issue: `KEY|TYPE|STATUS|PRIO|parent|labels|summary`). Spawn the coordinator with the **product plan** (its dependency graph), the **BOARD GLANCE**, a **spec pointer** (`output/{project_name}/.factory/spec.md` — the coordinator reads only the section of a slice it dispatches), `WAVE CAP: {pool_size}`, and wave history from `state.json`. **Do NOT pass the full stories/spec text — the coordinator plans from status + the dependency graph alone, and never re-reads Done stories' detail.** **The coordinator dispatches only `factory-ai-generated` stories/tasks sitting in `In Development` — i.e. HUMAN-AUTHORIZED at the 4b.9 gate.** Stories in Ready for Development or Human Review are NOT dispatchable (the human hasn't moved them); `factory-manual` items are never dispatched (humans own them). It returns the DISPATCH PLAN (slices, file-ownership boundaries, contracts, QA focus), or `ALL_WAVES_COMPLETE` → exit the loop, or `AWAITING_HUMAN_AUTHORIZATION` (work remains but none of it is In Development) → tell the user which stories await their move in Human Review and WAIT — never proceed on their behalf.
  - **Slack ping on `AWAITING_HUMAN_AUTHORIZATION`** *(skip if `slack_enabled = false`)*: ping ONCE per wave, then wait - `slack.ps1 ask "Wave {W} cannot start for {project_name}: no story is in In Development. Awaiting your authorization: {KEYS}. Move the ones you approve on the board, then reply 'ready'." -Title "{project_name} - awaiting authorization" -Context "wave {W} blocked" -Options "ready" -Links "Board={links.jira_board_url}" -TimeoutSec 540 -Mention`. On `REPLY:` re-read the board; dispatch ONLY what the board shows In Development.

**2. Build (parallel) on a wave branch.** First cut the wave's branch off the latest master: `git -C output/{project_name} checkout -B wave/{W} master` — **all of this wave's work lands here, never on master directly** (master only ever receives merged, reviewer-approved PRs). For each dispatched slice (its story is ALREADY in **In Development** — the human put it there; the factory never performs that transition): **NOW fetch that slice's full detail** — `jira.ps1 info <STORY-KEY>` for title + description + acceptance criteria (the glance only had a summary line). Full story text is pulled ONLY for the ≤{pool_size} slices being dispatched this wave, never for the whole board. Then spawn `developer` agents (background, up to {pool_size} slices concurrently) — but **the dispatch unit is a single STORY**: within a slice its stories build SEQUENTIALLY, one developer spawn per story, each completed story going straight through gate → commit → PR → review → merge (steps 3–5.5) before the slice's next story is dispatched. Pass each spawn: the story, its slice's scope + OWNS FILES boundary, contract, spec, design directory, that story's Jira sub-task keys, and its `FEATURE FLAG` when flagged. Developers update their own SUB-TASKS (**In Development only** — the pipeline owns the gate stages, the human owns story authorization). **When a story LEAVES In Development for Code Review, the orchestrator CLOSES that story's completed sub-tasks** (`transition <SUBTASK> "Done" -Agent orchestrator`). Nothing else ever closes them: developers only move sub-tasks IN, so without this they pile up in the In Development column forever, inflate its count, and make the human-authorization gate unreadable on the board — the human sees a crowded column and cannot tell which cards are actually awaiting their move. Leave open only sub-tasks whose work genuinely remains (e.g. a split story finishing in a later wave). A developer reporting `BOUNDARY CONFLICT` pauses that slice: re-run the coordinator with the conflict; never let two agents write one file. *(pool_size=1 → one slice per wave, so the wave PR is effectively a per-slice PR.)*

**3. Integration gate (before EVERY story PR).** When a story's developer finishes (i.e. before each PR opens — the wave's last run doubles as the wave gate): `npx tsc --noEmit`, **the real production build** (`npm run build` / stack equivalent — MANDATORY, `tsc` alone misses framework build errors and lets them reach the Docker build), and the FULL existing test suite **run with coverage** (`vitest run --coverage` / `pytest --cov` / stack equivalent — the runner is configured with the threshold, see spec-writer). **HARD GATE: overall line coverage ≥ 90%** (override with `COVERAGE_MIN`; a project with a legitimately-untestable surface may lower it ONLY with a one-line justification recorded in `tests/README.md`). **The DENOMINATOR is audited, not just the percentage**: the coverage config's `include` MUST be the project's whole source tree (e.g. `src/**`), never a hand-picked list of files. A percentage computed over only the files that already have tests is meaningless and is a REJECTABLE finding at code review — the reviewer checks the config, not just the number. `exclude` entries are allowed only for genuinely untestable surfaces (modules with import-time side effects, or UI needing a DOM the project has no test harness for), and **each exclusion carries its own one-line justification in the config**. A useful tell that a denominator is honest: it still contains files sitting at 0%. A red test OR coverage below the threshold is a gate FAILURE → route to the responsible slice's developer to add the missing unit tests (coverage misses name the exact uncovered files/lines). Failures → bounded slice fix loop: route each failure to ITS slice's developer, max **2 attempts per slice per wave** (commit `factory: wave {W} fix — ...` per attempt). A slice still failing is **PARKED**: revert nothing, flag stays off, story → **Parked** with a comment (`-Agent coordinator`), coordinator blocks its dependents. Max **3 parked slices per retrospective cycle** — then stop the loop and report to the user. Push `wave_gate wave={W} result={pass|fail} parked={k}` and `coverage wave={W} pct={n}` *(grafana optional)*.

**3.5 TOKEN-BUDGET GUARD (every slice, checked after each developer/fix/gate cycle).** Each story carries a ballpark estimate (`size-*` label → S=350k/M=600k/L=900k/XL=1.4M; the slice's budget = the sum of its stories'). Track the slice's ACTUAL spend from the `agent_run` events you push (all agents attributed to the slice). **When actual exceeds 125% of the estimate, PARK the story immediately** — do not start another attempt: story → **Parked** (`-Agent coordinator`) with a comment stating (a) estimated vs consumed tokens and the overrun % and (b) the **additional estimated tokens to complete** (a fresh ballpark for the REMAINING work, from what's built vs left). Also re-size the item to reality (`jira.ps1 size <KEY> -Size <new>` — updates the label + Expected Tokens card field) and push a `token_overrun story={KEY} est={n} actual={n}` event *(grafana optional)*. The human decides: unpark (drag to In Development) to spend the extra budget, or descope. This guard exists because a runaway slice burns the project's whole token budget silently — 25% over is the tripwire, parking is the brake.

**4. Commit + flags (per completed STORY, on the wave branch).** Commit ONLY the completed story's owned files to `wave/{W}` (`factory: <KEY> — <story title>`) — NOT to master, and never bundle several stories into one commit: the commit IS the next PR's delta, so a bundled commit produces exactly the oversized PR this flow exists to prevent. Flags for the wave's flagged slices already exist (created at Phase 4 start, default off) — verify with `unleash.ps1 list {project_name}` if in doubt.

**5. Push branch, DEV deploy, open the PR.** *(if `deploy_enabled = false`, every env stage below collapses to its local check and the gate counts as verification; if `bitbucket_enabled = false`, skip push/PR and the reviewer reviews the local diff as before.)*
- Push the branch: `bitbucket.ps1 push output/{project_name} {slug} wave/{W}`.
- Open the completed STORY's PR: `bitbucket.ps1 create-pr {slug} wave/{W} master "<KEY>: <story title>" "<story, AC summary, flag, gate results>"` — delta-only by construction (the previous PR already merged). **Verify it fits the size budget** (`pr-diff` line count, excluding lockfiles/generated); over budget → decline it and re-open split by sub-task. Capture `PR <id> <url>` into `state.json`. AT MOST ONE open PR per project — parallel slices' completions queue behind it.
- Move THAT story to **Code Review** (`-Agent coordinator`, comment naming the PR url).
- **DEV deploy runs once per wave, after the wave's LAST story PR merges** (not per PR — a docker build per story is waste): `cicd.ps1 build {project_name}` → `deploy {project_name} dev` → `smoke {project_name} dev` (tag = the merged master SHA). Push `wave_deployed wave={W} tag={sha} slices={KEYS}`.

**5.5 CODE REVIEW — the PR gates In Development→QA Review. Runs once per STORY-PR, as each opens.** Fetch its diff: `bitbucket.ps1 pr-diff {slug} {prId} > output/{project_name}/.factory/reviews/pr-{prId}.diff`. Read `.claude/agents/reviewer.md`, spawn a `reviewer` with the story, its slice's dispatch (scope + OWNS FILES), the **PR (slug/id/url) and the PR diff file** (the review artifact — the reviewer reviews the PR, not the working tree), spec, and design directory. Small diffs are the point: the reviewer goes deep on one story instead of skimming a wave. Push `review wave={W} slice={KEY} story={KEY} verdict={approved|changes_requested}`.
- `CHANGES_REQUESTED` → post each finding to the PR (`bitbucket.ps1 comment-pr {slug} {prId} "<finding>"`), transition the story to **Return to Development** (`-Agent reviewer`, with the reject summary) — it is the highest-priority lane, so pick it up at the next dispatch (coordinator moves it to In Development) and route the blocking findings to the slice's developer (same 2-attempt budget as gate failures), who **fixes on the SAME wave branch**; re-run the integration gate, re-push the branch (the PR updates in place), redeploy dev, re-review. Budget exhausted → `bitbucket.ps1 decline-pr` (if the whole wave is parked) and PARK the slice (as in step 3).
- `APPROVED` → post the approval comment on the PR (`-Agent reviewer`), then merge immediately: `bitbucket.ps1 approve-pr {slug} {prId}` + `bitbucket.ps1 merge-pr {slug} {prId} merge_commit` (a 400 from approve-pr means the token's user authored the PR — Bitbucket forbids self-approval; the reviewer's verdict is the real gate, proceed to merge). Save the review to `.factory/reviews/wave-{W}-<KEY>.md`; the wave proceeds to promotion once every slice's LAST story PR has merged.

**6. PROMOTE to QA env + QA verification (parallel per slice).** When every story PR of the wave has merged to master (all slices review-approved): promote the SAME dev artifact (build-once — no rebuild after merge): `cicd.ps1 promote {project_name} qa` → `smoke {project_name} qa`; push `promoted env=qa tag={sha}`. Move each slice's story to **QA Review** (`-Agent qa`). For each slice: read `.claude/agents/qa.md`, spawn a `qa` agent (up to {pool_size} concurrently) with the slice, its flag (or `none`), the **qa env** DEPLOYMENT access, the coordinator's QA focus, and `REFERENCE LINKS: {refs_spec}` (it files its own bugs, so it needs the spec to pass on `-Refs`). Flagged slices get the DUAL-STATE protocol (off-pass: invisible/inert + full regression; on-pass: acceptance + toggle contract — toggles hit Unleash's `development` environment, which the dev/qa/uat deployments read); unflagged slices get acceptance + regression. QA results live in `tests/` + `tests/README.md` (the stored record).
**Defects**: every defect QA finds gets a Jira **Bug** (`create-bug ... <STORY-KEY> -Refs "{refs_spec};Test Run Results={links.test_runs}"` — linked to its story, carrying the reference links) AND a pinning test asserting the intended contract (per qa.md's Defect Protocol). **HARD RULE — a red test blocks ALL promotion**: while any test in the suite fails, the artifact does not promote to uat or prod, regardless of how cosmetic the defect looks. QA failures move the story to **Return to Development** (`-Agent qa`, comment); it is auto-dispatched ahead of bugs and new work, so the fix routes to the slice's developer (2-attempt budget) and re-enters the flow: In Development → Code Review (re-review) → re-promote to qa → QA Review → re-run the FULL suite (must be fully green). **Bugs rank just below it** — a Bug raised against an already-authorized story also dispatches straight to In Development, after any rework in Return to Development. When the verifying run is green, transition the Bug to **Done** (`-Agent qa`, comment naming the verifying tag). Never test an artifact that skipped review.
After QA's test commits land, re-run the project typecheck over the whole tree (test code must typecheck too — e2e runners transpile loosely and hide type errors that break the next wave's gate).
**TEST AUDIT (adversarial, breaks QA grading its own homework).** Before promoting past qa, spawn the `reviewer` in **`MODE: TEST AUDIT`** with the slice's ACs + the QA `TEST DIFF` (`git -C output/{project_name} diff <pre-qa>..HEAD -- tests/`). It checks every AC has a test that would FAIL if unmet and rejects tautological/always-green tests. `CHANGES_REQUESTED` → route to the slice's QA to strengthen the tests (2-attempt budget, re-run the suite, re-audit); this **blocks promotion** exactly like a code finding. `APPROVED` → proceed. Push `review wave={W} slice={KEY} verdict=... kind=test-audit`. *(This is the #1 anti-hallucination cross-check on the objective gate — a green suite is only trustworthy if the tests can fail.)*

**6.2 LIGHTHOUSE audit (per wave, orchestrator-run).** When the suite is green against qa: `powershell -File .claude/quality/lighthouse.ps1 audit http://127.0.0.1:{port} output/{project_name}/.factory/quality "{comma-separated key public paths}"` (tunnel to the qa env; paths = the pages this wave added/changed plus `/`). Budgets: a11y>=90, seo>=90, best-practices>=80, perf>=50 (env-overridable; see `.claude/quality/README.md`). Push `lighthouse` event with the scores. BELOW BUDGET = a gate failure routed to the slice's developer (same 2-attempt budget, re-enters at dev); `SKIPPED` (toolchain missing) is recorded as SKIPPED — never treated as a pass. `skip lighthouse` opts out for projects with no meaningful web surface. Commit `lighthouse-summary.txt`; the large HTML/JSON reports stay local (gitignored).

**6.5 PROMOTE to UAT + PM final review → PM Review stage (per wave).** When every surviving slice is QA-green: `cicd.ps1 promote {project_name} uat` → `smoke {project_name} uat`; push `promoted env=uat tag={sha}`; move each slice's story to **PM Review** (`-Agent product-manager`). Re-run the full regression suite against the uat deployment (orchestrator-run, results passed on). Spawn `product-manager` with `MODE: UAT_REVIEW`, the wave's slices + product plan (Promotion focus lines), the QA reports, the uat test results, and the uat access. **PM's approve/reject is a comment on the story** (`-Agent product-manager`). Push `uat wave={W} slice={KEY} verdict={approved|rejected}` per slice. Save the verdicts to `.factory/uat/wave-{W}.md` (committed).
- `UAT_REJECTED` slices → move the story to **Return to Development** (`-Agent product-manager`, comment); it is picked up first at the next dispatch — route the user-visible gap to the slice's developer (2-attempt budget) and re-enter the flow (In Development → Code Review → QA Review → PM Review). Budget exhausted → PARKED.
- Note: uat holds the whole wave's artifact — a rejected slice blocks the wave's prod promotion until fixed or parked; a parked slice's flag stays OFF and its story sits in **Parked** (human decision queue), then the wave re-promotes without waiting for it.

**7. PROMOTE to PROD + close the wave.** Precondition: full suite green (zero red tests) AND PM Review approved. `cicd.ps1 promote {project_name} prod` → `smoke {project_name} prod`; push `promoted env=prod tag={sha}`. For each approved slice: flagged → `unleash.ps1 enable {project_name} {ff_name} development 100` (the dev/qa/uat release state; **prod reads Unleash's `production` environment and flips there are HUMAN-ONLY, in the Unleash UI**); story → **Done** (`-Agent qa`); push `slice_done wave={W} story={KEY} flag={ff|none}`. Update `state.json` (`waves` history: n, slices, tag, gate/review/qa/uat results, promoted envs, parked). Confluence *(if enabled)*: refresh "Test Documentation" (tests/README.md) and **"Test Run Results"** (`.factory/test-runs.md` — append EVERY suite execution of the wave: date, stage, env+tag, scope, X/Y result, verdict, defects found with Bug keys; on the FIRST wave also create the **"Playwright Test Report"** page from `.factory/playwright-report.md` — how to run the suite and read the HTML report). Push the flag snapshot events (as in Phase 4 start).

**8. RETROSPECTIVE BOOKKEEPING — run at every wave close, right here.** This is what replaced the sprint boundary; it costs no agent and no tokens.

For **each story that just reached Done**, apply the per-story flag check from "Cadence-Based Ceremonies": increment `retro.stories_since_last_retro`, and append a `flag_queue` row if the story needed extra fix attempts, drew a `CHANGES_REQUESTED`, was rejected by QA or PM, produced a Bug, carried a CRITICAL/HIGH security finding, or had its design/scope corrected by the human. Push one `retro_flag` event per flag. A clean story adds nothing but the counter.

Then evaluate the trigger — **3+ flags, OR any `severity: high` flag, OR 20 stories since the last retro, whichever hits first**. If it fires: push `retro_trigger` with the reason and **run Phase 5.5 now**, before the next dispatch (never mid-wave — that is why this sits at the wave close). Phase 5.5 resets the queue, optionally runs the refactorer, and hands control back here.

Then loop to the next dispatch.

---

### Step 4e — Security Scanner  *(runs per wave; skip entirely if `security_enabled = false`)*

Read `.claude/agents/security-scanner.md`. Spawn subagent with full context:

```
PROJECT NAME: {project_name}
TECH STACK: {tech_stack}
USER STORIES: {user_stories}
OUTPUT DIRECTORY: output/{project_name}/
```

This agent must:
- Run the full stack through `.claude/security/scan.ps1`: Gitleaks (secrets), Semgrep (SAST), Trivy (dependency CVEs + license compliance) — and OWASP ZAP (DAST) by starting the generated app locally, scanning it, and stopping it (web apps/APIs only)
- Install the Gitleaks pre-commit hook into the generated repo (`scan.ps1 install-hook`)
- Report a VERDICT (gate: CRITICAL/HIGH) and, for each actionable finding, name the responsible builder agent
- Never modify code — findings are fixed via Step 4g

Report: "Security scan complete — VERDICT {PASS/FAIL}: {n} critical, {m} high, {k} medium ({skipped} scanner(s) skipped). Report: output/{project_name}/.factory/security/security-report.md"

**Confluence** *(skip if `confluence_enabled = false`)*: publish the scan report:
```
powershell -File .claude/confluence/confluence.ps1 ensure-page {jira_project_key} "Security Report" output/{project_name}/.factory/security/security-report.md
```
(Re-publish this page after each fix-loop re-scan so the page reflects the final verdict.)

**Jira** *(skip if `jira_enabled = false`)*: for every CRITICAL/HIGH finding, file a Bug (linked to the story whose slice owns the finding — third argument; omit only for whole-project findings). It lands on the board immediately — there is no sprint to add it to:
```
powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} -Agent security-scanner create-bug "[Security] <tool>: <one-line finding>" "<severity, rule, location, recommended fix from the report>" <STORY-KEY> -Odc "activity=security;trigger=coverage;type=<checking|algorithm|interface>;qualifier=<missing|incorrect>;impact=security" -Fr "<owning story's FR>" -Refs "{refs_spec};Security Report={links.security_report}"
```
Every CRITICAL/HIGH finding also lands a **`severity: high` flag** in `state.json.retro.flag_queue` (reason `security`) — that is a retrospective severity override, so the retro runs at the next wave boundary (see "Cadence-Based Ceremonies").
Record the finding → BUG-KEY mapping in `.jira/tickets.json` under a `"bugs"` object.

---

### Step 4f — Implementation Validator

Read `.claude/agents/implementation-validator.md`. Spawn subagent with full context:

```
PROJECT NAME: {project_name}
TECH SPEC: {tech_spec}
USER STORIES: {user_stories}
OUTPUT DIRECTORY: output/{project_name}/
```

This agent must:
- **Run the full test suite first** (install test deps if needed, using the exact commands documented in `tests/README.md`) and capture per-story pass/fail results — test execution is the primary evidence, code reading is secondary
- Read every generated file in `output/{project_name}/`
- Check each user story acceptance criterion → mark PASSED / FAILED / MISSING, citing the test result AND the code location
- Check each spec requirement → mark COVERED / NOT COVERED
- List specific file and line where each item is satisfied (or note it's absent)

Report full validation results, including the test-run summary (command, exit code, passed/failed counts, failing test names grouped by story).

Do NOT close out the Jira board yet — Step 4g decides final story status.

---

### Step 4g — Fix Loop (bounded — max 3 attempts)

If the validator reports every criterion PASSED, the test suite is green, AND the security verdict is PASS (or security is disabled), skip straight to the Jira close-out below.

Otherwise, repeat up to **3** times:

1. **Group the failures by slice and responsible agent**: application code wrong/missing → a `developer` agent scoped to the failing slice (with the coordinator's original file boundary for that slice); the test itself is defective (asserts something the story never required) → a `qa` agent for that slice. **Security findings (CRITICAL/HIGH)** go to a `developer` agent for the slice owning the finding (secret/vulnerable code → that slice; vulnerable dependency → one developer owning the manifest for the fix).
2. **Re-spawn each responsible agent** with its normal full context PLUS: the story text, the validator's findings for that story, the exact failing test output, and any security findings assigned to it (tool, rule, location, recommended fix). Instruct it: "Fix ONLY the reported failures. Do not break passing behavior. Do not weaken or delete tests to make them pass. Do not suppress or ignore security rules — fix the code or bump the dependency" (qa may fix a test only when the test contradicts the story). Remember the additive-migrations rule applies to fixes too.
3. **Re-run the full test suite** with the commands from `tests/README.md`. If security findings were being fixed, also re-run: `powershell -File .claude/security/scan.ps1 all output/{project_name} [url]`.
4. **Commit**: `git -C output/{project_name} add -A` then `git -C output/{project_name} commit -m "factory: fix attempt {n} — <stories/findings>"`.
5. Increment `fix_attempts` in `state.json`. If the suite is green AND the security verdict is PASS → exit the loop.

Tell the user at each attempt: "Fix attempt {n}/3 — {stories being fixed} — {result}."

After the loop exits (fixed, or attempts exhausted), re-run the implementation-validator once for the final audit, then:

**Jira: close out the board** *(skip if `jira_enabled = false`)*: using the FINAL validator verdict, transition each story:
- All acceptance criteria **PASSED** → move to **Done**:
  ```
  powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} -Agent implementation-validator transition <STORY-KEY> "Done"
  ```
- Any criterion **FAILED / MISSING** after all attempts → move back to **To Do** and comment:
  ```
  powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} -Agent implementation-validator transition <STORY-KEY> "To Do"
  powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} -Agent implementation-validator comment <STORY-KEY> "Validation gap after {fix_attempts} fix attempt(s): <what failed / is missing>"
  ```
- Security Bugs filed in Step 4e: finding resolved (re-scan no longer reports it) → **Done**; still present after all attempts → **To Do** with a comment naming what remains:
  ```
  powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} -Agent security-scanner transition <BUG-KEY> "Done"   # or "To Do"
  powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} -Agent security-scanner comment <BUG-KEY> "Still present after {fix_attempts} fix attempt(s): <tool/rule/location>"
  ```

---

### Step 4g.5 — Final Deploy Refresh  *(skip entirely if `deploy_enabled = false`)*

The app is ALREADY live in all four environments — wave promotions did that. This step only refreshes the environments when the fix loop (4g) changed code after the last wave:

1. If 4g made no code changes → record the last wave's tag as final in `state.json` and skip to 4g.7.
2. Otherwise: push `deploy_start`, run `cicd.ps1 build {project_name}` → `deploy {project_name} dev` → `smoke {project_name} dev`, then re-promote the refreshed artifact through the chain: `promote qa` → `promote uat` → `promote prod` (smoke each; fixes at this stage were already validator/security-verified, so the stage gates are the smokes; on artifact failure re-spawn the cicd-deployer per its self-fix rules, max 2 retries), commit (`factory: deploy refresh — envs dev..prod tag={sha}`), push `deployed namespace={project_name}-prod tag={sha}` and `phase_complete phase=4g.5`, and update `deploy_tag` in `state.json`.
3. On FAILURE: push `deploy_failed reason={category}`; file ONE Jira Bug *(if `jira_enabled`)*: `powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} -Agent cicd-deployer create-bug "[DEPLOY] {project_name}: <exact error>" "<full error output + the failing cicd.ps1 step>"`; CONTINUE to 4g.7 — a failed deploy never blocks the pipeline; the last successful wave deploy remains live. List it in Phase 5.

Report: "Deployment current — namespace {project_name}, image {project}:{sha}, /health OK." (or "unchanged since wave {W}" / the exact failure)

---

### Step 4g.7 — Technical Writer (user guides)

Runs AFTER the fix loop and deploy (so the guides describe final, validated behavior and can include access info) and BEFORE Step 4h (so the guides ship in the published repo).

Read `.claude/agents/technical-writer.md`. Spawn subagent with full context:

```
PROJECT NAME: {project_name}
MODE: create   (or `update` with CHANGED STORIES on a backlog-addition run)
REQUIREMENTS: output/{project_name}/.factory/requirements.md
USER STORIES: output/{project_name}/.factory/stories.md
TECH SPEC: output/{project_name}/.factory/spec.md
DESIGN DIRECTORY: output/{project_name}/design/   (frontend projects only — user-flows.md + wireframes.md orient walkthroughs/troubleshooting; the built app stays the source of truth)
OUTPUT DIRECTORY: output/{project_name}/
ACCESS INFO: <deploy_url / local run instructions from the README, plus seed login guidance>
VALIDATION GAPS: <stories that FAILED validation, if any — the writer must not document them as working>
```

This agent must:
- Write end-user guides under `docs/user-guide/` ONLY (index.md + one file per area), grounded in the actually-built UI
- Cover every persona from the requirements and every validated story's workflow; derive troubleshooting entries from the stories' error criteria
- Keep every file's H1 stable across runs (it becomes the Confluence page title)
- **Produce the in-app help bundle**: `docs/user-guide/help-content.json` (contextual topics keyed by `route` + `screenshot` stems, stable `id`s) and `docs/user-guide/help-screenshots.json` (the capture manifest — one entry per screen a topic references, `auth:true` for logged-in screens)
- Return the file → page-title table from its report

**Capture the in-app screenshots from the LIVE deployment** *(skip if `deploy_enabled = false` — the guide then ships without images, never a gate)*: start a tunnel to the prod (or qa) env, then run the capture, saving PNGs into the app's public assets so they ship with the build:
```
powershell -File .claude/help/screenshots.ps1 capture http://127.0.0.1:{port} output/{project_name}/docs/user-guide/help-screenshots.json output/{project_name}/public/help {seed_admin_email} "{seed_admin_password}"
```
A `SKIPPED` (no toolchain) is recorded, never a pass. The **in-app Help feature** (the `/help` route + contextual "?" button/panel that renders `help-content.json` + `public/help/*.png`) is APPLICATION code — specced by the product-manager, built by a developer in the wave loop; this step supplies the content and images it serves.

Commit: `git -C output/{project_name} add -A` then commit `factory: user guides + in-app help — docs/user-guide/ + public/help/`. Push event `phase_complete phase=4g.7`.

**Confluence** *(skip if `confluence_enabled = false`)*: publish the guides from the agent's report — `index.md` first as the parent, then every section under it:
```
powershell -File .claude/confluence/confluence.ps1 ensure-page {jira_project_key} "User Guide" output/{project_name}/docs/user-guide/index.md
powershell -File .claude/confluence/confluence.ps1 ensure-page {jira_project_key} "User Guide - {Title}" output/{project_name}/docs/user-guide/{file}.md "User Guide"
```
(One `ensure-page` per section file, parented to "User Guide". Idempotent — later backlog additions update the same pages.)

Record the "User Guide" page URL as `links.user_guide` and run the FINAL link refresh *(skip if `jira_enabled = false`)* — by now the repo, dashboards and guides all exist, so every closed story ends up carrying the full navigation set:
```
powershell -File .claude/jira/jira.ps1 -Project {jira_project_key} link-refs "project={jira_project_key}" -Refs "{refs_spec};User Guide={links.user_guide};Dashboards={links.grafana_dashboard_url}"
```

Report: "User guides complete — {N} sections written and published to Confluence." (or what was skipped)

---

### Step 4h — Bitbucket Publish  *(skip entirely if `bitbucket_enabled = false`)*

Publish the finished project to Bitbucket. Run this AFTER the final validator audit and Jira close-out, and make the completion commit FIRST so the push includes the full history:

1. Set `phase_completed = "done"` in `state.json` and make the final git commit (`factory: build complete — validation <X/Y> criteria passing` — see the Phase 4 commit list).
2. Read `.claude/agents/bitbucket-publisher.md`. Spawn subagent with full context:

```
PROJECT NAME: {project_name}
PROJECT DESCRIPTION: <one line: what the project is, from the approved analysis>
PROJECT KEY: {jira_project_key}   <- one key shared by the Jira project and the Bitbucket project
OUTPUT DIRECTORY: output/{project_name}/
```

The agent verifies credentials, ensures the project's own Bitbucket **project** exists in the workspace (`ensure-project` — Bitbucket workspaces can't be created via API, so a project-per-project is the workspace-level grouping), creates the repository under it if it doesn't exist (always private), points `origin` at it, and pushes the current branch via `.claude/bitbucket/bitbucket.ps1`. It never force-pushes and never modifies code. If the run has no Jira key (`skip jira`), derive the key the same way Phase 2.5 would.

3. From its report, record the repo web URL as `bitbucket_url` (also store it in `state.json`). On a change request this step pushes the new commits to the SAME repo — a plain fast-forward push.
4. The push includes `deploy/` and `bitbucket-pipelines.yml` from Step 4g.5 (when it ran). After the FIRST push of a repo, enable CI so the config actually runs: `powershell -File .claude/bitbucket/bitbucket.ps1 enable-pipelines {project_name}` — if this fails, note it in Phase 5; do not block.

Report: "Published to Bitbucket — {bitbucket_url} ({N} commits on {branch})." If the publish FAILED, report the exact error in Phase 5 under "Items needing attention" — do not retry destructively.

---

## PHASE 5 — Completion Report

If Step 4h was skipped (`bitbucket_enabled = false`), set `phase_completed = "done"` in `state.json` and make the final git commit now (otherwise Step 4h already did both).

**Grafana close-out** *(skip if `grafana_enabled = false`)*: provision the project's OWN dashboard folder ("Project - {project_name}", created idempotently by `app-dashboard`) containing its app dashboard AND its per-project pipeline dashboard, then mark the run:
```
powershell -File .claude/grafana/grafana.ps1 app-dashboard {project_name}
powershell -File .claude/grafana/grafana.ps1 event {project_name} run_complete criteria_passed={X} criteria_total={Y}
powershell -File .claude/grafana/grafana.ps1 annotate "Factory: {project_name} build complete" factory,{project_name}
```
If the project uses feature flags (`feature_flags = enabled` and the server was available), push a FINAL flag snapshot so the dashboard shows end-of-run state: run `unleash.ps1 snapshot {project_name}` and relay the `flag_state` + `flags` events exactly as in Phase 4.
Capture the dashboard URL that `app-dashboard` prints as `grafana_dashboard_url`.

**Confluence close-out** *(skip if `confluence_enabled = false`)*: write the completion summary below (the block between the ruler lines) to `output/{project_name}/.factory/build-report-{R}.md` as markdown (where `{R}` = `release-1` on the initial build, or `change-{change_request_count}` on a backlog addition), then publish it:
```
powershell -File .claude/confluence/confluence.ps1 ensure-page {jira_project_key} "Build Report - {R}" output/{project_name}/.factory/build-report-{R}.md
```

Then output a final summary to the user:

```
Software Factory Complete
─────────────────────────────────────────
Project : {project_name}
Location: output/{project_name}/

Tests    : X/Y passing (run by validator)
Stories  : X/Y acceptance criteria passing
Spec     : X/Y requirements covered
Security : PASS/FAIL — n critical, m high (gitleaks/semgrep/trivy/zap; report in .factory/security/)
Fixes    : {fix_attempts} fix attempt(s) used

Git      : {N} commits on master (scaffold, design, foundation, one per wave + fixes)
Waves    : {W} waves — {S} slices shipped, {P} parked (or "none parked")
Deploy   : minikube envs dev|qa|uat|prod tag={sha} — /health OK in all, metrics {shipping|skipped} (or "skipped"/"FAILED: reason")
Flags    : {F} flags in Unleash ({unleash_url} — {list: ff_x=on, ff_y=off}) (or "disabled for this project" / "skipped — plan defaults hardcoded")
Bitbucket: {bitbucket_url} — {branch} pushed, CI enabled (or "skipped")
Grafana  : folder "Project - {project_name}" — app dashboard {grafana_dashboard_url} + "Pipeline - {project_name}"; shared "Software Factory - Pipeline" (or "skipped")
Jira     : project {jira_project_key} — backlog: A Done / B in-flight / C To Do
Board    : {links.jira_board_url}
Docs     : {confluence_space_url} — Requirements, Spec, Design x3, Tests, Security, User Guide ({N} sections), Build Report (or "skipped")

[If any FAILED or MISSING items:]
Items needing attention:
  - [story/spec item] → [what's missing]

Next steps:
  1. cd output/{project_name}
  2. [first setup command from README]
  3. [run command from README]
─────────────────────────────────────────
```

If validation found gaps, remind the user: "You can ask me to fix any of the items above, or run `/factory` again with an updated idea."

---

## PHASE 5.5 — Retrospective  *(cadence-triggered, not sprint-bound)*

**When this runs.** There is no sprint to close, so this phase has no fixed position in the pipeline. Run it the moment ANY trigger from "Cadence-Based Ceremonies" fires — **3+ flags in the queue, a `severity: high` flag, or 20 stories since the last retro, whichever comes first** — evaluated at each wave boundary (never mid-wave; let in-flight developers finish). It therefore fires DURING Phase 4's wave loop as often as the work warrants, not only at the end of a run.

**Also run it once at the end of a completed build**, after the Phase 5 completion report, even if no trigger fired — a finished release is worth one look back regardless of how clean it was. If a triggered retro already ran within the last 3 stories, skip this one rather than repeat it.

1. **Compose the RUN EVIDENCE for THIS CYCLE ONLY** — everything since `retro.last_retro_at`, never the whole project history:
   - The **flag queue** (`state.json.retro.flag_queue`) — the spine of the evidence: each flagged story, its reason, and which agent owned it. This is what the retro is actually about.
   - Validator verdicts + test totals + coverage for stories completed this cycle
   - Security verdict with counts (this cycle's scans)
   - Fix-loop history (attempt → responsible agent → what was fixed → result)
   - Reviewer verdicts (`APPROVED` / `CHANGES_REQUESTED` + why), QA and PM UAT rejections
   - Deploy outcomes, parked stories, token estimate-vs-actual for this cycle's stories
   - Board counts (Done / in-flight / To Do) and `git -C output/{project_name} log --oneline {retro.last_retro_at.sha}..HEAD`
   - Which trigger fired (flag-count / severity-override / story-ceiling) — the retro should know why it was called.

1.5. **Risk Register REFRESH** *(feeds the retro)*: spawn the `risk-analyzer` in `MODE: REFRESH` with the RUN EVIDENCE + the PRIOR REGISTER — it marks risks **Realized** (citing bug keys/ODC, parked slices, token overruns, security findings), closes mitigated ones, and retro-adds any realized-but-unforeseen risk flagged `(realized-unforeseen)`. Update `.factory/risk-register.md`, republish the Confluence page, push `risk_analysis mode=refresh` event. Include the refreshed register's summary (realized + unforeseen counts) in the retro's RUN EVIDENCE — unforeseen realized risks are exactly what the retrospective should learn from.

2. Read `.claude/agents/retrospective.md`. Spawn subagent with:

```
PROJECT NAME: {project_name}
CYCLE: {retro.cycle}
TRIGGER: {flag-count | severity-override | story-ceiling | end-of-build}
FLAG QUEUE: <the flag_queue rows: story, reason, agent, severity>
RUN EVIDENCE: <the cycle summary composed above>
OUTPUT DIRECTORY: output/{project_name}/
PRIOR FEEDBACK: <contents of every existing .claude/feedback/*.md, or "none">
```

2.5. **Ping Slack** *(skip if `slack_enabled = false`)*:
   ```
   powershell -File .claude/slack/slack.ps1 ask "Retrospective cycle {C} for {project_name} is ready ({X} flagged stories, triggered by {trigger}). Approving delivers the agent feedback to .claude/feedback/ and publishes the retro to Confluence." -Title "{project_name} - Retrospective cycle {C}" -Context "Phase 5.5 - triggered by {trigger}" -Options "approve | skip | or describe edits" -Links "{refs_spec}" -Mention
   ```
   Standard contract: `REPLY:` is the human's answer; `TIMEOUT`/`UNAVAILABLE` -> ask in the terminal. Never deliver feedback or publish without an explicit approval.
3. **Present the retrospective to the user** and ask:
> "Retrospective cycle {C} is ready ({X} flagged stories over {S} completed; triggered by **{trigger}**). On **approve** I will:
> (a) deliver the agent-feedback rows to `.claude/feedback/` so every future run learns from them, and
> (b) publish the retro to Confluence as 'Retrospective - Cycle {C}'.
> Reply **approve**, describe edits (I'll re-run the retro with your corrections), or **skip** (no delivery, no page)."

4. **On approve**:
   - For each row of the Agent Feedback table, APPEND to `.claude/feedback/{agent}.md` (create the file with a `# {agent} — retrospective feedback` heading if missing):
     ```
     ## {YYYY-MM-DD} - {project_name} cycle {C}
     - {feedback} (evidence: {evidence})
     ```
   - Write the full retro to `output/{project_name}/.factory/retro-cycle-{C}.md` and publish it *(skip if `confluence_enabled = false`)*:
     ```
     powershell -File .claude/confluence/confluence.ps1 ensure-page {jira_project_key} "Retrospective - Cycle {C}" output/{project_name}/.factory/retro-cycle-{C}.md
     ```
   - Push the event *(skip if `grafana_enabled = false`)*:
     ```
     powershell -File .claude/grafana/grafana.ps1 event {project_name} retro cycle={C} feedback_items={X} agents={Y} recurring={Z}
     ```
   - If the retro flagged RECURRING issues, remind the user: "Recurring feedback for {agents} — consider promoting it into their `.claude/agents/` instruction files (I can do that now if you want)."

5. **Reset the cycle** — this is what arms the next trigger, so never skip it (do it on approve AND on skip; only the feedback delivery is gated by approval):
   ```json
   "retro": { "cycle": {C+1}, "stories_since_last_retro": 0, "flag_queue": [],
              "last_retro_at": { "cycle": {C}, "sha": "<current HEAD sha>", "at": "<ISO now>" } }
   ```
6. **Tech-debt paydown** *(skip if the user replied `skip refactor`)* — the retro says what hurt, the refactorer fixes what it safely can. Spawn the `refactorer` (`.claude/agents/refactorer.md`) on branch `refactor/cycle-{C}` cut off master, with the just-approved retro, the spec/design conventions, and the existing Tech-Debt Register. Precondition: the full suite is **green**. Its Tasks ride the normal branch → PR → reviewer → dev→qa→uat→prod flow and are pre-authorized (they do NOT pass the Human Review gate). Push `refactor cycle={C} applied={a} deferred={d}`.

7. **Resume the wave loop.** A triggered retro is a pause, not an ending: once the reset and any refactor Tasks are done, the coordinator dispatches the next wave from the same continuous backlog. Only an end-of-build retro has nothing left to resume into.

Report: "Retrospective cycle {C} complete — {X} feedback items delivered to {Y} agents, published to Confluence. Flag queue reset; next retro at 3 flags / high-severity / 20 stories." (or what was skipped)
