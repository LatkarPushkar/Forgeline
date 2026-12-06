# Design: Vertical Slicing, Coordinator & Feature-by-Feature Delivery

Status: **APPROVED and IMPLEMENTED (2026-07-11).** This document is the design
record; the implementation lives in SKILL.md Phase 4 (steps 4b/4c/4d), the
coordinator/developer/qa agent files, and CLAUDE.md.
Date: 2026-07-11
Decisions locked in discussion:
- Wave-level deployments (not per-slice), human-only production flag flips
- QA verifies BOTH flag states (on + off) wherever a feature flag exists
- **Waves are UNIVERSAL — every project builds and deploys in waves.** There is
  no big-bang mode. Feature flags remain the per-project choice (change 9) and
  control only RELEASE semantics, not delivery structure:
  - flagged project: deploy != release (dark launch, dual-state QA, flips)
  - non-flagged project: deploy = release (wave features live on deploy;
    QA = acceptance + regression on live, no dual-state pass)

---

## 1. Goals

1. Build and deploy **feature by feature** (vertical slices), not layer by layer.
2. Run multiple developer/QA agents **in parallel** where slices are independent.
3. Coordinate through **Jira** (task state) + the **repo** (artifacts), so any new
   run resumes by reading the board.
4. Separate **deploy** from **release**: every non-foundation slice ships dark
   behind an Unleash flag; release = flipping the flag with targeting.

## 2. Delivery structure vs release control (two independent axes)

- **Delivery structure: ALWAYS waves.** Every project — flagged or not, big or
  tiny — is built as foundation slice + waves. Small projects degenerate to
  foundation + one wave; `skip deploy` projects keep the wave structure with
  the deploy step reduced to the integration gate.
- **Release control: the existing Phase 1.7 flag question (unchanged).**
  - `enabled`: every non-foundation slice ships behind its flag, default off;
    dual-state QA; release = flag flip (development auto after QA, production
    human-only in the Unleash UI)
  - `disabled`: wave features are live the moment the wave deploys; QA runs
    acceptance + regression against the live deployment; Done = deployed + QA
    green. The PM's `recommend` path should nudge production-facing projects
    toward flags since visibility is per-wave without them.

No `delivery_mode` field; `state.json` records pool sizes and wave history only.

## 3. Agents

### New
- **coordinator** (opus, read-only: Glob/Grep/Read + jira.ps1 board reads via orchestrator-provided evidence)
  - The *brain*, never the hands: subagents cannot spawn subagents, so the
    coordinator returns a DISPATCH PLAN and the orchestrator executes it.
  - Inputs: product plan (slice graph = the PM's end-to-end feature breakdown),
    Jira board state (story/sub-task statuses), spec, wave cap N, prior wave
    results.
  - Output per round: which slices are READY (dependencies met), which run in
    parallel this wave (max N), per-slice FILE-OWNERSHIP boundaries (each slice
    lists the files/modules it may touch; shared hot files — schema.ts, route
    indexes, package.json, nav/shell components — are assigned to exactly ONE
    slice per wave or deferred), and what is blocked and why.
  - At every run start (fresh or resume) the coordinator re-reads the board:
    Jira is authoritative for task status; state.json for approvals/config.

- **developer** (sonnet, Write + scoped Bash) — a POOL, not a single agent.
  Full-stack per slice: implements the slice's backend + frontend + migration
  against the spec and design system, inside its file-ownership boundary.
  Must follow the ADDITIVE-MIGRATIONS rule (below). Updates its Jira sub-tasks
  (`-Agent developer-{k}`) as it works: In Progress -> Done per sub-task.

- **qa** (sonnet, Write tests + scoped Bash incl. unleash.ps1 enable/disable
  on the development environment ONLY) — a POOL. Per slice: writes the slice's
  Playwright/API tests, runs them against the LIVE wave deployment, and for
  flagged slices runs the DUAL-STATE protocol (section 7). Restores every
  flag's intended state after testing. Transitions the story In Review -> Done
  evidence (final transition done by validator close-out as today).

Pool sizes: asked at project kickoff (Phase 1.7, same question set): number of
developer agents and QA agents (= wave cap N). Default N=2. "Shuffling" FE/BE
is inherent: every developer is full-stack per slice.

### Retired agents
- **backend-builder, frontend-builder, test-verifier are RETIRED** — no
  pipeline path uses them once waves are universal. Their accumulated rules
  migrate into the new agents: scoped-write discipline + service patterns ->
  developer.md; the design-is-binding contract -> developer.md; Playwright
  policy + tests/README.md traceability duties -> qa.md. Their
  .claude/feedback/ files (if any) are folded into the new agents' files.
  Net agent count stays 17 (minus 3, plus coordinator/developer/qa).
- The foundation slice is built by one developer agent.
- implementation-validator: runs the FINAL whole-app audit after the last wave
  (unchanged duties, moved to the tail).
- Everything else (researcher, PM, story-writer, spec-writer, bootstrapper,
  ux-designer, observability, security-scanner, cicd-deployer, technical-writer,
  bitbucket-publisher, retrospective) keeps its role; ux-designer MUST
  complete before wave 1 (design system precedes parallel frontends).

## 4. Slicing model

- Slice = one story (or a tight story cluster) spanning UI + API + data,
  taken from the PM's end-to-end feature breakdown (its Depends-on column is
  the dependency graph; the PM's build order seeds wave ordering).
- **Foundation slice** (always wave 0, sequential, flag-less): scaffold
  completion, schema core, auth/session/RBAC, app shell + nav, settings,
  health endpoint. Deployed first.
- Jira mapping: story = slice; sub-tasks = the slice's work items (the
  spec-writer creates them per slice); the coordinator treats sub-task status
  as the intra-slice progress signal.

## 5. Wave lifecycle (the new Phase 4 core)

```
wave W: coordinator dispatch (<= N ready slices, file boundaries)
  -> N developer agents in parallel (each: code + migration + unit tests,
     Jira sub-tasks updated as they go)
  -> INTEGRATION GATE (sequential): npx tsc --noEmit + full test suite green;
     failures -> bounded slice fix loop (max 2 per slice per wave, routed to
     that slice's developer)
  -> COMMIT per slice + wave commit; flags created in Unleash (default OFF)
  -> WAVE DEPLOY: cicd.ps1 build + deploy + smoke (image tag = wave SHA)
  -> QA (parallel per slice): tests against the live deployment;
     dual-state protocol for flagged slices (section 7)
  -> QA green: flag flipped ON in the development environment (auto);
     stories -> Done in Jira; grafana events pushed
  -> coordinator re-reads board -> wave W+1
```

- Deploys are PER WAVE, not per slice (locked decision).
- **Production flips are human-only**, done in the Unleash UI with targeting;
  the factory never touches the production environment's flag state.
- After the last wave: global tail = security scan (whole project), final
  validator audit, user guides, Bitbucket publish, completion report, retro.

## 6. Deployment & migration rules

- Every wave deploy is the SAME application, one image, tag = short git SHA.
- **Additive-migrations rule (hard rule for developer agents):** while any
  flag is off, schema changes must be backward-compatible — add tables/columns
  (nullable or defaulted); never rename/drop/narrow in a feature slice.
  Destructive changes only in a dedicated cleanup slice AFTER the flag is
  removed (PM's "Remove when" column drives this).
- Rollback ladder: flag off (instant) -> redeploy previous wave tag (minutes).
- Deploy failure policy unchanged: never blocks the pipeline; the wave's
  stories stay In Review, bug filed (`-Agent cicd-deployer`), coordinator
  marks the wave undeployed and pauses flag flips until a deploy succeeds.

## 7. QA dual-state protocol (flagged slices)

For every flagged slice, QA runs BOTH states against the live deployment:

- **Flag OFF pass** (production's state at deploy time):
  - Feature UI completely absent (no dead controls, gaps, console errors)
  - Feature routes/APIs refuse cleanly (404/403, never 500)
  - FULL regression suite passes with the new code dormant
- **Flag ON pass**:
  - The story's full acceptance criteria
  - Runtime-toggle contract: no restart needed; data created while ON
    survives OFF->ON
- Only deterministic states are tested (0%/100%); rollout percentages are
  release config, not QA config. Targeting rules are tested via user context
  (admin sees / non-admin doesn't).
- QA restores the flag's intended post-wave state (ON in development) and
  never touches production.
- When a flag is later removed (cleanup slice), the same QA retires the
  off-state tests.
- Definition of Done (flagged story): merged -> deployed dark -> OFF-state QA
  green -> ON-state QA green -> flipped in development -> Jira Done.

## 8. Coordination substrate

- **Jira = task state.** Sub-task transitions by developers, story transitions
  at gates, everything `-Agent`-attributed (change 13). New runs: coordinator
  reads the board first; a story already Done is never re-dispatched.
- **Repo = artifacts.** Spec slices, API contracts, migrations, tests — the
  handoff medium between agents is files, not Jira comments.
- **state.json = approvals/config** (delivery_mode, pool sizes, wave history:
  `waves: [{n, slices, deployed_tag, qa: pass/fail}]`).
- Conflict rule: Jira wins for status; state.json wins for configuration.

## 9. Observability & docs touchpoints

- New Grafana events: `wave_start`, `wave_gate` (pass/fail), `wave_deployed`
  (tag, slices), `slice_done`, plus existing flag events. Pipeline dashboard
  gains a wave panel.
- Live flag tracking (change 11) is the release console during/after waves.
- Confluence: unchanged pages, plus the Build Report lists per-wave history.
- Jira board semantics: In Progress = slice being built; In Review = deployed
  dark + QA running; Done = flag flipped in development (feature live in dev).

## 10. Failure & budget guards

- Slice fix loop: max 2 attempts per slice per wave; an unfixed slice is
  PARKED (story -> To Do with validator comment), its flag stays off, its
  dependents are blocked by the coordinator — the wave still ships the
  healthy slices. Global fix budget: max 3 parked slices per retro cycle, then stop
  and report (mirrors today's bounded-loop philosophy).
- Token/session budget: default N=2; the orchestrator runs developers as
  background agents and gates waves synchronously. If a session dies mid-wave,
  resume re-reads the board: sub-tasks Done tell the coordinator what survived.

## 11. Implementation checklist (when approved)

1. `.claude/agents/coordinator.md`, `developer.md`, `qa.md` (new); DELETE
   backend-builder.md, frontend-builder.md, test-verifier.md after migrating
   their rules into developer.md / qa.md
2. SKILL.md: Phase 1.7 gains the pool-size (wave cap N) question next to the
   existing flag question; Phase 4 rewritten as foundation + wave loop
   (sections 5-7); tail (security/validator/guides/publish/report/retro)
   unchanged
3. spec-writer: spec organized per slice (contracts per slice); sub-tasks
   created per slice
4. product-manager: breakdown explicitly marks the foundation slice; build
   order = wave seed
5. unleash.ps1: no changes (enable/disable/snapshot suffice); QA agent gets
   scoped permission for development-env toggles
6. grafana: new events + wave panel in factory-pipeline + project-pipeline
7. CLAUDE.md: universal-wave lifecycle, agent table (net 17), Jira status
   semantics
8. Pilot: one small project (3-4 slices, N=2) before trusting it on anything
   large

## 12. Open risks (accepted)

- Parallel token burn and session limits (mitigated: N=2 default, board-driven
  resume)
- Shared-file contention (mitigated: coordinator-assigned ownership, foundation
  first, one-owner-per-hot-file per wave)
- Wall-clock per wave includes a deploy (~minutes) — acceptable at N=2
- Two sources of truth (mitigated by the authority rule in section 8)
