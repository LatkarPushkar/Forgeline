# Software Factory — Complete Reference

One document to understand the entire factory in a single read: what it is, the
21 agents, every pipeline phase, the delivery mechanism (vertical slicing + four
environments), every integrated tool, and every dependency. Installing and running
it: [installation.md](installation.md) and [running-the-factory.md](running-the-factory.md).

---

## 1. What it is

An AI-powered **software factory**: you give it one plain-English idea, it
produces a fully structured, tested, security-scanned, **deployed** software
project — driven by a chain of **21 specialized agents** with **5 human approval
checkpoints** plus a **Human Review gate** (no story is built until a human moves
it), and a cadence-triggered retrospective loop that makes the agents learn
continuously. Delivery is continuous Kanban — one backlog, no sprints, no Scrum
board.

- **Entry points:** `/factory "your idea here"` in Claude Code (a skill at
  `.claude/skills/factory/SKILL.md` — the orchestrator), or the **Factory
  Console** web UI (`console/start.cmd` → http://localhost:4310), which starts and
  steers the same runs and lets the human make every board move.
- **Output:** every generated project lands in `output/{project-name}/`.
- **Philosophy:** mirror a real software team — separate agents for research,
  planning, design, build, review, QA, security, deploy, docs, retro — each with
  a single responsibility and restricted tools, so no agent "grades its own
  paper."

### The whole flow in one line

```
idea → interview → analyze → risk register → product plan → stories → spec
     → scaffold → UX design + visual prototype → HUMAN REVIEW GATE
     → foundation slice → waves of vertical slices (build → review → qa → uat → prod)
     → security scan + validation (per wave) → user guides → publish
     → retrospective (cadence-triggered) → refactor
```

Every unit of work is tracked on a **Jira Kanban board**, documented in
**Confluence**, designed in **Penpot**, version-controlled in **Bitbucket**,
flag-gated by **Unleash**, built by **Tekton** and deployed to **minikube**,
observed in **Grafana** and **PostHog**, and relayed to the human on **Slack**
and in the **Factory Console**.

---

## 2. The 21 agents

Each agent is a subagent with restricted `tools` and an assigned `model` in its
YAML frontmatter (`.claude/agents/{name}.md`). Boundaries are what make it
reliable — a read-only agent literally cannot write code.

| # | Agent | Model | Writes files? | Shell? | Responsibility |
|---|-------|-------|---------------|--------|----------------|
| 1 | requirements-researcher | opus | No (text only) | No | Interviews the human (relayed by orchestrator), synthesizes the requirements document |
| 2 | idea-analyzer | sonnet | No (read-only) | No | Chooses tech stack + project direction from the idea + requirements |
| 3 | risk-analyzer | opus | No (text only) | No | Living **Risk Register** (scored L×I, FR-traced, owners, Mermaid matrix); re-run in DELTA mode on change requests and REFRESH mode at each retro |
| 4 | product-manager | opus | No (text only) | No | Priorities (P0/P1/P2), feature-flag plan, end-to-end breakdown = the slice graph; also does **UAT_REVIEW** (uat→prod gate) |
| 5 | story-writer | sonnet | No (text only) | No | User stories with acceptance criteria, grouped under the requirements epics |
| 6 | spec-writer | opus | No (read-only) | No | Full technical specification incl. the runtime feature-flag mechanism |
| 7 | project-bootstrapper | haiku | Yes (scaffolding) | Yes (setup) | Folder structure, config files, empty stubs |
| 8 | ux-designer | sonnet | Yes (`design/` only) | No | Design system (AA tokens), ASCII wireframes, user flows, `design/preview.html` visual prototype — **binding** on all frontend |
| 9 | coordinator | opus | No (dispatch plans only) | No | Reads a status-only glance of the Jira board, plans each wave: which slices run, file-ownership boundaries (rework → bugs → new work) |
| 10 | developer (pool) | sonnet | Yes (its slice's owned files only) | Yes (scoped) | Builds ONE vertical slice end to end (data + backend + frontend) plus its unit tests |
| 11 | reviewer | opus | No (verdicts only) | Yes (read-only PR diff) | Adversarial code-review gate **dev→qa** per story PR; also `MODE: TEST AUDIT` on QA's tests |
| 12 | qa (pool) | sonnet | Yes (tests only) | Yes (run suites + dev-env flag toggles) | Playwright e2e + API + axe-core a11y tests vs the **live qa deployment**; dual-state for flagged slices |
| 13 | refactorer | opus | Yes (behavior-preserving refactors + pinning tests) | Yes (scoped) | Tech-debt paydown right after each approved retro (and before change-request batches); full suite green before AND after |
| 14 | observability-builder | sonnet | Yes (instrumentation only) | Yes (verify endpoints) | `/health`, `/metrics`, JSON logs, `monitoring/` Alloy config, PostHog wiring |
| 15 | security-scanner | sonnet | No (scan only) | Yes (scans + app for DAST) | Runs Gitleaks/Semgrep/Trivy/ZAP, files CRITICAL/HIGH as Jira Bugs |
| 16 | implementation-validator | sonnet | No (audit only) | Yes (run tests) | Runs the full suite + audits app vs spec, drives Jira Done/To-Do |
| 17 | technical-writer | sonnet | Yes (`docs/user-guide/` only) | No | End-user guides + the in-app help bundle (`help-content.json`, screenshot manifest) |
| 18 | retrospective | opus | No (read-only) | No | Evidence-based retro over one cadence cycle; approved feedback delivered to `.claude/feedback/` |
| 19 | bitbucket-publisher | sonnet | No (publish only) | Yes (bitbucket.ps1 + read-only git) | Creates the private repo, pushes history, enables Pipelines |
| 20 | cicd-deployer | sonnet | Yes (deploy artifacts only) | Yes (cicd.ps1 + read-only git) | Writes `deploy/` (Dockerfile + k8s + pipelines), owns the cluster resource budget, deploys to dev |
| 21 | codebase-analyst | opus | No (read-only) | Yes (install deps, run the existing suite, read-only git) | **Brownfield onboarding**: reconstructs tech direction, requirements, baseline spec and test baseline from an existing codebase |

**Greenfield and brownfield.** `/factory "<idea>"` builds a new project. `/factory adopt <path-or-git-url>` onboards an existing one: import a copy (the origin is never pushed to), the codebase-analyst reconstructs the documents a greenfield run would have produced, a human approves them at Checkpoint B, and from then on change requests flow through the same agents and gates (no foundation slice; the test baseline is the regression gate; coverage applies to new and changed code). `/factory tasks <project>` turns a project into validated coding tasks for evaluating AI (`taskmode/`).

**Pools:** `developer` and `qa` are *pools* — up to N (the chosen `pool_size`,
default 2) run in parallel per wave, one per slice.

---

## 3. The pipeline, phase by phase

Human approval checkpoints are marked ⏸️. **No code is written before APPROVAL #5.**

| Phase | What happens |
|-------|--------------|
| **1 — Requirements** | requirements-researcher runs an interview (max 3 rounds, each question carries a default; the orchestrator relays because subagents can't talk to the human), then synthesizes a requirements document: goal, personas, **epics with FR ids**, NFRs, out-of-scope, assumptions (from skipped questions), risks |
| ⏸️ **#1** | Confirm requirements — especially the assumptions |
| **1.5 — Analysis** | idea-analyzer returns project type, recommended stack (one per layer + justification), core features, complexity, suggested name |
| ⏸️ **#2** | Confirm tech stack + direction. Workspaces are provisioned in every enabled platform right after (Jira project, Confluence space, Bitbucket project, Grafana folder, Penpot project — one shared key) |
| **1.6 — Risk register** | risk-analyzer builds the living Risk Register from the requirements; High risks are put to the human at Checkpoint #3 |
| **1.7 — Product plan** | Two delivery questions asked first: (a) feature flagging yes/no/recommend, (b) `pool_size`. product-manager returns priorities (P0/P1/P2), the `ff_*` flag plan, the end-to-end feature breakdown (= slice graph, one FOUNDATION slice marked), and the Release 1 cut line. Every feature carries a **Promotion focus** line (what qa proves, what the PM judges in uat) |
| ⏸️ **#3** | Confirm priorities, flags, and slicing |
| **2 — Stories** | story-writer writes user stories (priorities come FROM the plan) with acceptance criteria + `Covers: FR-x.y`, ending with an `── EPICS ──` block |
| ⏸️ **#4** | Confirm stories |
| **2.5 — Jira sync** | `ensure-project` creates the per-project Jira workspace; epics + stories created; Release 1 = P0+P1 moved to Ready for Development (P2 stays in To Do). Confluence space created; Requirements + Product Plan published |
| **3 — Spec** | spec-writer produces the full technical spec (folder tree, data models, endpoints, components, env vars, deps, setup) + the Unleash flag mechanism for flagged projects |
| ⏸️ **#5** | Confirm spec — **last gate before any code** |
| **3.5 — Jira sync** | Sub-tasks created per story; spec published to Confluence |
| **4a — Bootstrap** | project-bootstrapper writes folders, config files, `.env.example`, `.gitignore`, the project's own CLAUDE.md + README, `docs/requirements.md`. Repo `git init`'d; Bitbucket repo created + first push |
| **4b — UX design** | ux-designer writes `design/*.md` + `design/preview.html` (visual prototype); orchestrator publishes to **Confluence** and **Penpot**, and the prototype as a Claude Artifact |
| ⏸️ **4b.9 — Human Review gate** | Every planned story moves to **Human Review** and the factory STOPS. The human reviews the planning package and moves each authorized story to **In Development** — by dragging it in Jira or under **Your moves** in the Factory Console. Nothing else makes a story buildable |
| **4c — Foundation slice (wave 0)** | coordinator dispatches the foundation slice alone (schema core, auth/RBAC, app shell, settings, `/health`); observability-builder instruments it; cicd-deployer writes multi-env `deploy/` artifacts and ships the first **dev** deploy; then the foundation rides the full promotion pipeline like any slice. "Environments and Access" + "Monitoring and Observability" Confluence pages published |
| **4d — Wave loop** | Repeat until `ALL_WAVES_COMPLETE`: coordinator dispatches ≤N independent slices → developers build in parallel → integration gate (tsc + full suite, 2 fixes/slice then parked) → wave commit + **dev deploy** → **reviewer** per slice → **promote to qa** → **qa** per slice → **promote to uat** → **PM UAT review** → **promote to prod** → flags ON in dev → stories **Done**. (See §4 and §5.) |
| **4e — Security** (per wave) | security-scanner runs the full stack; CRITICAL/HIGH → Jira Bugs (and a high-severity retro flag); report published to Confluence |
| **4f — Validation** (per wave) | implementation-validator runs the full suite + audits every acceptance criterion & spec requirement |
| **4g — Fix loop (max 3)** | Security findings + residual gaps routed to slice developers/qa; re-test/re-scan; Jira close-out |
| **4g.5 — Deploy refresh** | Re-promotes the chain only if 4g changed code; else last tag stays live |
| **4g.7 — User guides** | technical-writer writes `docs/user-guide/` + the in-app help bundle; published to Confluence; real screenshots of the live deployment captured into `public/help/` |
| **4h — Publish** | Final completion commit + last push; Pipelines CI verified |
| **5 — Completion report** | Grafana dashboards provisioned; Build Report published; summary printed |
| **5.5 — Retrospective** | cadence-triggered (3+ flags / high-severity flag / 20 stories); the retrospective agent analyzes that cycle's evidence; on human **approve**, agent feedback appended to `.claude/feedback/{agent}.md` (injected into every future spawn of that agent) and the retro published to Confluence; the flag queue resets and the **refactorer** pays down safe tech debt before the next wave |

---

## 4. Delivery mechanism — vertical slicing in waves

The factory never builds "all backend, then all frontend." It builds **vertical
slices**: each slice is one user story implemented end to end (database +
API + UI), independently shippable.

- **Foundation slice first (wave 0):** the substrate everything rides on — schema
  core, auth/session/RBAC, HTTP envelope, app shell + navigation, the flag
  mechanism, the eight seam stubs, `/health`. Built alone, flag-less, before any
  parallel work.
- **Coordinator-dispatched waves:** the coordinator reads a status-only glance
  of the Jira board (the source of truth for what's done) and the product plan's
  slice graph, considers only stories a human has moved to In Development, then
  dispatches up to `pool_size` **independent** slices per wave, preferring
  unblocking power, P0 before P1, and minimal file overlap.
- **Hard file-ownership boundaries:** each dispatched slice gets an explicit list
  of files it may touch. Shared "hot" files (schema barrel, nav registry,
  `package.json`, seams) are owned by **at most one** slice per wave. A developer
  that needs a file it doesn't own must **report a BOUNDARY CONFLICT and stop** —
  never a quiet edit. This is what makes parallel waves safe.
- **Additive-migrations rule:** feature slices only `CREATE TABLE` / add
  nullable-or-defaulted columns — never rename/drop/narrow. The core table is
  fully pre-declared by the foundation so no later slice alters it. Destructive
  changes happen only in a dedicated cleanup slice after a flag is removed.
- **Seams pattern:** later-wave UI that must appear inside earlier-wave pages is
  handled by null-returning stub components the foundation owns; the owning slice
  replaces its own seam file — no shared-file edit, no circular dependency.
- **Rework first:** a code-review `CHANGES_REQUESTED`, a QA failure or a PM UAT
  rejection moves the story to **Return to Development**; the coordinator
  dispatches that lane before bugs and before new work.
- **Parking:** a slice that exhausts its **2 fix attempts** moves to **Parked**
  (nothing reverted, flag stays off, a comment explains why); its dependents are
  blocked and only the human moves it back to In Development. Max 3 parked slices
  per retro cycle, then stop and report.
- **Team size (`pool_size`) changes mid-run:** an increase tops up the current
  wave with any slice that doesn't collide with in-flight work; a decrease takes
  effect at the next wave.

### The Kanban board

One continuous backlog — no sprints, no Scrum board. Projects are
**company-managed Kanban** sharing one site-level workflow (`jira.ps1
ensure-workflow`, once per site); `jira.ps1 setup-board` maps its 10 statuses to
columns:

```
To Do → Ready for Development → Human Review → In Development → Code Review → QA Review → PM Review → Done
                                     (human only) ▲            │ rejections ▼
                                                  └── Return to Development (auto-dispatched first)
                                     Parked (fix budget exhausted — human moves it back)
```

P0+P1 stories (Release 1) move to Ready for Development; P2 stays in To Do until a
human pulls it. The human's moves — authorize, unpark, pull from the backlog —
can be made in Jira or under **Your moves** in the Factory Console.

---

## 5. The four-environment promotion model

Every project runs in the local **minikube** cluster across **four namespaces**:
`{project}-dev`, `{project}-qa`, `{project}-uat`, `{project}-prod` — each with its
**own database and data**.

**Build once, promote the artifact — never rebuild.** The image is built once in
dev; `cicd.ps1 promote` reads the exact tag running in the previous environment
and applies it to the next. The same binary flows dev → qa → uat → prod.

```
 build (dev)          ┌─ reviewer APPROVED ──┐   ┌─ qa PASS (green suite) ─┐   ┌─ PM UAT_APPROVED ─┐
  developer  ──►  DEV ─┤                      ├─► QA ─┤                     ├─► UAT ─┤                  ├─► PROD ─► story Done
   builds            └─ CHANGES_REQUESTED ───┘   └─ red test / bug ───────┘   └─ UAT_REJECTED ────┘
        ▲                     │                         │                          │
        └─────────────────────┴─── any gate failure re-enters at DEV, re-passes review, nothing skips ───┘
```

- **dev→qa gate:** the **reviewer** agent's code review (story coverage, spec
  conformance, boundary compliance, security basics, design binding).
- **qa→uat gate:** the **qa** agent's Playwright suite against the **live qa
  deployment** — must be fully green. Flagged slices get **dual-state QA** (flag
  off = invisible/inert + full regression; flag on = acceptance + toggle
  contract; only 0%/100% tested).
- **uat→prod gate:** the **product-manager** in **UAT_REVIEW** mode judges each
  story's user-visible outcome in the uat env (with the qa report + a uat suite
  re-run as evidence).
- **prod = Done:** a story closes only when its artifact is live in prod. Prod
  pods read Unleash's **production** flag environment, so flagged features arrive
  dark — **production flag flips are human-only**.

**Manifest placeholders** (substituted at apply time by `cicd.ps1`): `__NS__`
(namespace), `__TAG__` (image tag), `__UNLEASH_ENV__` (`development` for
dev/qa/uat, `production` for prod), `__PROMJOB__` (Prometheus job label = slug in
prod, `{slug}-{env}` elsewhere).

### Bug & test policy (hard rules)

- **Every QA-found defect → a Jira Bug**, created **priority Highest**, linked to
  its parent story (a "Relates" link), plus a **pinning test** asserting the
  intended contract. The bug is set Done only when a fully-green re-run verifies
  the fix.
- **A red test blocks all promotion** — the artifact stays in qa no matter how
  cosmetic the defect; the fix re-enters at dev and goes back through review.
- **Bug fixing outranks new development** — while any Bug is open on the board,
  the coordinator dispatches only bug fixes; no new slice starts until zero open
  bugs.
- After QA's test commits land, the wave gate re-runs a **full-tree typecheck**
  (e2e runners transpile loosely and hide type errors otherwise).

---

## 6. Integrated tools (dependencies)

Every external system is wrapped by a single PowerShell client under `.claude/`.
Nothing else talks to these APIs directly. Every integration is **opt-out** and
**per-project keyed** (one shared key — e.g. `ECMS` — ties a project's Jira
project, Bitbucket project, Confluence space, and Penpot project together).

| Tool | Purpose | Client | Key setup | Opt-out |
|------|---------|--------|-----------|---------|
| **Jira Cloud** | Agile tracking: Epics → Stories → Sub-tasks, continuous Kanban backlog, board | `.claude/jira/jira.ps1` (REST v3 + Agile v1) | `JIRA_SITE`, `JIRA_EMAIL`, `JIRA_API_TOKEN`, `JIRA_PROJECT_KEY` in `config.local.ps1` | `skip jira` |
| **Confluence Cloud** | One space per project; every document published as pages | `.claude/confluence/confluence.ps1` | Reuses Jira creds (or `CONFLUENCE_*`) | `skip confluence` |
| **Bitbucket Cloud** | Private repo per project, full history, Pipelines CI | `.claude/bitbucket/bitbucket.ps1` (REST 2.0 + git push) | `BITBUCKET_WORKSPACE`, `BITBUCKET_USERNAME`, `BITBUCKET_APP_PASSWORD`/API token | `skip bitbucket` |
| **Grafana Cloud** | Pipeline telemetry (Loki) + app metrics (Prometheus) + dashboards | `.claude/grafana/grafana.ps1` | Stack URL + service-account token + Loki push creds; optional Prom push creds | `skip grafana` |
| **Unleash OSS** | Runtime feature flags (`ff_*`), kill switches, gradual rollout | `.claude/unleash/unleash.ps1` | Installed in-cluster by `cicd.ps1 flags` (ns `factory-flags`) | `skip flags` |
| **Penpot** (self-hosted) | UX design canvas — designs published as editable boards | `.claude/penpot/penpot.ps1` | Docker Compose (`docker-compose.yaml`), `PENPOT_URL/EMAIL/PASSWORD` | `skip penpot` |
| **minikube / Docker + Tekton** | 4-env deployment (dev/qa/uat/prod), in-cluster kaniko builds, ingress gateway, monitoring | `.claude/cicd/cicd.ps1` | WSL2 + Docker Desktop + minikube (6 GB / 2 CPU) + kubectl; Tekton Pipelines + registry add-on for the tekton engine | `skip deploy` |
| **Security stack** | Gitleaks + Semgrep + Trivy + OWASP ZAP | `.claude/security/scan.ps1` | winget/pip installs (auto-offered) | `skip security` |
| **Slack** | Human-in-the-loop pings; answers taken from the thread (never an approver) | `.claude/slack/slack.ps1` | Slack app with `chat:write` + `channels:history`, bot invited; `SLACK_BOT_TOKEN`, `SLACK_CHANNEL` | `skip slack` |
| **PostHog Cloud** | Product analytics in generated apps (uat/prod only, runtime key) | `.claude/posthog/posthog.ps1` | `phc_` project key | `skip posthog` |
| **Lighthouse / axe-core** | Per-wave a11y/SEO/best-practices/perf budgets; zero-violation axe scans in QA specs | `.claude/quality/lighthouse.ps1` | none (npx + Chromium/Edge) | `skip lighthouse` |
| **Mermaid CLI** | Renders diagram blocks to SVG for Confluence | `.claude/mermaid/` (`mmdc`) | `npm --prefix .claude/mermaid install` | falls back to code blocks |

**Factory Console** (`console/`) is the local web UI over all of this: portfolio of
projects, start/resume/change-request runs (driven through the Claude Agent SDK),
checkpoint answers and permission prompts, the promotion path with links into each
environment, and the human's board moves. It binds to `127.0.0.1` only. See
`console/README.md` and decisions 0004–0009 in `docs/decisions/`.

All `config.local.ps1` files are **gitignored** — secrets are never committed.
Secrets never appear on a command line (the audit hook logs all tool inputs) —
e.g. the Grafana k8s Secret and the Bitbucket push auth are piped in-process.

### Jira details
- **One project per generated project** (`ensure-project`, idempotent,
  company-managed Kanban; `setup-board` maps the columns). Every call carries
  `-Project {KEY}`.
- **Traceability:** stories carry `FR-*` labels, bugs carry FR + ODC labels;
  `.claude/jira/rtm.ps1` builds the Requirement Traceability Matrix.
- **Reference links:** every issue carries a maintained block of links to the
  Confluence pages, design docs, visual prototype, repo and dashboards
  (`-Refs` on create, `link-refs` to refresh).
- **Agent attribution:** every write carries `-Agent {name}` → a
  `factory-agent-{name}` label + byline on creates, an attribution comment on
  transitions, a prefix on comments. Filter the board by `factory-agent-*`.
- **Bug linking:** `create-bug "<summary>" "<desc>" <STORY-KEY>` makes a
  "Relates" link (or `-Epic` parents an integration bug under its epic); bugs are
  created **priority Highest**.
- State mapping saved to `output/{project}/.jira/tickets.json`.

### Grafana details (two levels)
- **Pipeline telemetry → Loki** (`job=factory`, `project`, `event`): events at
  every milestone — `run_start`, `approval`, `phase_complete`, `wave_start`,
  `wave_gate`, `wave_deployed`, `review`, `promoted` (env=qa|uat|prod), `uat`,
  `slice_done`, `tests`, `security_scan`, `fix_attempt`, `flags`/`flag_state`,
  `deployed`/`deploy_failed`, `published`, `run_complete`, `retro`.
- **App metrics → Prometheus** via in-cluster **Alloy** (ns `factory-monitoring`,
  `cicd.ps1 monitor`) scraping annotated pods. Canonical metric names are a
  **contract**: `http_requests_total`, `http_request_duration_seconds` (+
  `up`, `unleash_flag_enabled`, runtime metrics). Job label = slug (prod) /
  `{slug}-{env}`.
- **Dashboards:** one folder per project ("Project - {project}") with
  "App - {project}" and "Pipeline - {project}"; plus the shared "Software
  Factory - Pipeline".

### CI/CD details
- Client commands: `test`, `start`, `build`, `deploy <p> [env] [tag]`,
  `promote <p> <qa|uat|prod> [tag]`, `smoke <p> [env]`, `status <p>`, `url`,
  `undeploy <p> [env]`, `monitor`, `flags`, `open <p> <env>`, `close <p> [env]`,
  `gateway [start|status|stop]`, `expose <p> [env]`.
- **Engines:** `tekton` (kaniko builds in-cluster, pushed to the minikube registry;
  deploy/promote via the `factory-promote` Pipeline with an in-cluster smoke) or
  `docker` (host build + `minikube image load`). `CICD_ENGINE=auto` picks tekton
  when Tekton Pipelines and the registry add-on are present.
- **Environment links:** `gateway start` gives fixed addresses
  `http://<env>.<project>.localhost:8088`; without it, `open` starts a loopback tunnel.
- **Resource budget:** one 6 GB / 2 CPU node holds all four environments, the
  platform services and the builds; the cicd-deployer constrains limits as well
  as requests (decisions 0001–0003).
- Artifacts (cicd-deployer): `deploy/Dockerfile` (multi-stage, non-root,
  HEALTHCHECK), `deploy/k8s/` (placeholdered), `bitbucket-pipelines.yml`.
- A failed deploy **never blocks** the pipeline (files one Jira Bug, continues).

### Feature flags details
- Unleash OSS has a single project → flags are prefixed: plan flag `ff_x` for
  project `p` is Unleash feature `p.ff_x`.
- **Fallback contract:** with `UNLEASH_URL` unset, every flag resolves to the
  plan's Release 1 default — apps always run without the server (dev/CI/tests).
- Live flag state is scraped (`unleash_flag_enabled{flag}`) and shown on the
  per-project pipeline dashboard.

### Security stack details
- Gitleaks (secrets + git history, installs a pre-commit hook), Semgrep (SAST,
  `p/security-audit`), Trivy (dependency CVEs + **OSS license compliance** —
  deliberate FOSSA replacement), OWASP ZAP (DAST against the running app).
- Gate = CRITICAL/HIGH (`SECURITY_FAIL_ON` overrides). Missing scanners are
  SKIPPED, never treated as clean. Results in `output/{project}/.factory/security/`.

### Penpot details
- **Self-hosted only** — Penpot cloud sits behind a Cloudflare bot challenge that
  blocks all script API access. Runs via Docker Compose **outside** minikube.
- One Penpot project per factory project; one file per design doc; sections
  become monospace text boards (ASCII wireframes render faithfully). The factory
  only rewrites its own `factory:*` boards — human work is never touched.

---

## 7. State, resumability, git & safety

- **State file:** `output/{project}/.factory/state.json` holds the full approved
  requirements/plan/stories/spec text, approvals, `feature_flags`, `pool_size`,
  wave history, `phase_completed`, `retro` (cycle + flag queue). This is what makes resume possible.
- **Resume / change / new:** on `/factory`, existing state offers **resume**
  (continue an interrupted run), **change** (backlog addition — new stories join the
  same continuous backlog, delta spec, regression run), or **new**.
- **Git:** the orchestrator `git init`s each output project and commits after
  every Phase 4 step (plus one per fix attempt), Jira keys in messages; every
  commit is pushed to Bitbucket immediately.
- **Hook:** `.claude/hooks/pre-tool-use.ps1` runs before every Write/Edit/Bash/
  PowerShell — logs all tool inputs to `factory-audit.log`, **blocks every
  Write/Edit to the factory's own `.claude/` config** (sole exception:
  `.claude/feedback/`, the retrospective channel), and blocks a narrow set of
  destructive shell commands. Changes to `.claude/` therefore ship as patches in
  `docs/patches/` that a human applies with `git apply`.
- **Learning loop:** approved retrospective feedback in `.claude/feedback/{agent}.md`
  is appended to that agent's context on every future spawn; recurring issues get
  promoted into the agent's permanent instruction file by a human.

---

## 8. What you must have installed (dependencies at a glance)

| Requirement | Used for |
|-------------|----------|
| **Claude Code** (signed in) | runs the orchestrator + agents, from the terminal or through the Console's Agent SDK |
| **Windows PowerShell 5.1** | all integration clients are `.ps1` (ASCII-only; UTF-8 read explicitly where needed) |
| **Node.js 20.19+ + npm** | the Factory Console (Angular 21 + Express), Mermaid CLI, building/testing generated JS/TS projects |
| **Git (with Git Bash)** | every generated project is a repo; Git Bash copies sources in for the tekton engine |
| **Docker Desktop + WSL2** | container builds + minikube driver + Penpot compose |
| **minikube + kubectl** (+ Tekton Pipelines, registry add-on) | the four deployment environments and in-cluster builds |
| **Slack app** (optional) | decision pings answerable from the thread |
| **PostHog Cloud** (optional, free tier) | product analytics in generated apps |
| **Jira/Confluence Cloud account + API token** | tracking + docs (Confluence reuses Jira creds) |
| **Bitbucket Cloud account + app password/API token** | source publishing + CI |
| **Grafana Cloud account** (free tier) | telemetry + dashboards (optional) |
| **Gitleaks, Semgrep, Trivy, OWASP ZAP** | security scanning (auto-install offered) |
| **Penpot** (self-hosted via Docker Compose) | UX design publishing (optional) |

Each is verified by its client's `test` command at a pre-flight before Phase 1;
any that isn't configured can be skipped with its `skip {tool}` reply.

---

## 9. Directory map

```
factory/
├── CLAUDE.md                     ← the authoritative factory spec
├── console/                      ← Factory Console: api/ (Express + Agent SDK), web/ (Angular), start.cmd
├── brownfield/                   ← adopt.mjs, change.mjs (change requests on adopted code), graph.mjs (knowledge graph)
├── taskmode/                     ← Task Factory: mine, mutate, generate, newfeature, validate, solve, report
├── examples/                     ← sample codebases + their task-mode configs and results
├── evidence/                     ← the default task-mode report (gitignored)
├── docs/                         ← factory-level docs (this file, install/run guides)
│   ├── decisions/                ← architecture decision records (0001–0009)
│   └── patches/                  ← reviewed changes to .claude/, applied by a human
├── output/{project}/             ← every generated project
│   ├── .factory/state.json       ← resumable pipeline state
│   ├── .factory/knowledge-graph.{md,html,json} ← the code's knowledge graph
│   ├── .factory/project.json     ← adopted projects: the project profile
│   ├── .factory/changes/{id}/    ← adopted projects: one change request
│   ├── .factory/reviews|uat|security/ ← per-wave gate records
│   ├── .jira/tickets.json        ← Story→Jira-key map
│   ├── design/                   ← ux-designer output (binding)
│   ├── deploy/                   ← Dockerfile + k8s + pipelines
│   ├── tests/                    ← Playwright suites + README (traceability)
│   └── docs/user-guide/          ← technical-writer output
└── .claude/
    ├── skills/factory/SKILL.md   ← the orchestrator (/factory)
    ├── agents/*.md               ← the 21 agent definitions
    ├── hooks/pre-tool-use.ps1    ← audit + config-lock hook
    ├── feedback/{agent}.md       ← retrospective learning channel
    ├── jira/ confluence/ bitbucket/ grafana/ cicd/ unleash/ penpot/ security/
    │   slack/ posthog/ quality/ help/ mermaid/
    │                             ← one client + config + README per integration
    ├── cicd/tekton/              ← Tekton Tasks/Pipelines, applied on every run
    └── settings.json             ← hook matchers, permissions
```

---

*Generated from the factory's own `CLAUDE.md`, `SKILL.md`, and the 21 agent
definitions. For the exact runtime behavior of any step, the orchestrator
(`.claude/skills/factory/SKILL.md`) is the source of truth.*
