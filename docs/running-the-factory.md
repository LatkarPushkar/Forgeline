# Running the Software Factory

How to take an idea through a full build, using the **Factory Console** (the web UI) or
the terminal. Install first: [Installation](installation.md).

---

## Contents

1. [Two ways to drive it](#1-two-ways-to-drive-it)
2. [A run from start to finish](#2-a-run-from-start-to-finish)
3. [The Console, screen by screen](#3-the-console-screen-by-screen)
4. [Your decisions: checkpoints, moves, permissions](#4-your-decisions-checkpoints-moves-permissions)
5. [Resume and change requests](#5-resume-and-change-requests)
6. [Running from the terminal instead](#6-running-from-the-terminal-instead)
7. [Day-to-day operations](#7-day-to-day-operations)
8. [Reference: replies the factory understands](#8-reference-replies-the-factory-understands)

---

## 1. Two ways to drive it

| | Factory Console (recommended) | Terminal |
|---|---|---|
| Start | `console\start.cmd` → http://localhost:4310 | `claude` in the factory folder, then `/factory "idea"` |
| Answer checkpoints | Buttons and a reply box in the run view, with the document open beside it | Type in the terminal |
| Move stories (Human Review gate) | **Your moves** in the Work items panel | Drag the card in Jira |
| See every project | Portfolio page | Read `output/*/.factory/state.json` |

Both drive the same `/factory` skill with the same rules. A project started in one can be
resumed in the other. Slack works alongside either, and whichever channel you answer in
first wins.

---

## 2. A run from start to finish

```
Start a run ─► pre-flight ─► interview ─► #1 Requirements ─► #2 Tech direction
   ─► risk register ─► #3 Product plan ─► #4 Stories ─► #5 Spec
   ─► scaffold + UX design ─► HUMAN REVIEW GATE (you move stories)
   ─► foundation slice ─► waves: build ─► review ─► qa ─► uat ─► prod
   ─► security scan ─► validation ─► user guides ─► Bitbucket ─► retrospective
```

### Step 1: Start the Console

Double-click `console\start.cmd`. Your browser opens the **Portfolio**.

### Step 2: Start a run

Click **Start a run** (or **New project**), then choose **New project** and describe your
idea in a sentence or two:

> A booking app for a small dental clinic: patients pick a slot, staff manage the calendar.

Click **Start project**. The Console opens the **Run** view, a live conversation with the
factory.

### Step 3: Pre-flight

The factory checks each integration (Jira, Confluence, Bitbucket, Grafana, Slack, Penpot,
PostHog, security scanners, the cluster). For anything not configured it asks whether to
`skip` it. It then confirms the idea and asks you to reply **yes** to begin.

### Step 4: Requirements interview (up to 3 rounds)

The requirements researcher sends questions, and each one comes with a default. Answer the
ones you care about. Anything you skip becomes a written **assumption**, which you approve
at Checkpoint #1.

### Step 5: The five approval checkpoints

At each checkpoint the factory **publishes the document to Confluence first**, then stops
and asks. The run view opens the document beside the question.

| # | You approve | Look for |
|---|---|---|
| 1 | Requirements | Epics, FRs, scope, and especially the assumptions |
| 2 | Tech direction | Stack, project name/key. All workspaces (Jira, Confluence, Bitbucket, Grafana, Penpot) are created right after this |
| (risk) | Risk register | High risks that need your decision |
| 3 | Product plan | P0/P1/P2 priorities, the Release 1 cut, feature flags (you're asked `yes` / `no` / `recommend`) |
| 4 | User stories | Acceptance criteria, sizes |
| 5 | Technical spec | Architecture, data model, API. **No code is written before this approval** |

You can respond in three ways:

- **Approve and continue** (or type `yes`).
- **Edit the Confluence page directly**, then approve. The factory re-reads the page and
  builds from your version.
- **Describe what to change** in the reply box. The agent re-runs, re-publishes and asks
  again.

### Step 6: Design and the Human Review gate

The factory scaffolds the project and the UX designer produces the design system,
wireframes, user flows and a **visual prototype** (*View the visual prototype* on the
project page). Then every planned story moves to **Human Review** and **the factory stops**.

Nothing gets built until you authorize it:

1. Open the project page and review the documents under **Design and documents**.
2. In **Work items**, open the **Your moves** view.
3. Tick the stories you authorize, click **Move selected…**, and confirm.

They move to **In Development**, and the factory picks them up. Dragging the cards in Jira
works the same way. A Slack reply cannot authorize a build.

### Step 7: Waves

The factory builds the foundation slice first, then waves of up to *N* slices in parallel
(the developer pool). Each slice is built once and the same artifact is **promoted**:

```
dev ─► code review ─► qa (tests) ─► uat (PM acceptance) ─► prod = Done
```

You can watch this on the project page: the **Promotion path**, **Waves**, **Open bugs**,
and the **Came back** view for stories sent back for rework. Mostly you don't need to do
anything. The factory comes back to you only when:

- a story is **Parked** (its fix budget is exhausted). Review it and move it back with
  **Return to build** under Your moves.
- a **retrospective** is ready for approval.
- a permission request or question appears in the run view.

### Step 8: Finish

Security scan, full validation, user guides (with real screenshots and in-app `/help`),
publish to Bitbucket, and a final retrospective. The project lives in
`output/<project>/`, and each environment is reachable from the project page's
**Promotion path**.

---

## 3. The Console, screen by screen

### Portfolio (`/`)

- **Waiting for you**: runs and projects that need a decision. Start here.
- One card per project under `output/`: pipeline stage, stories, open bugs, waves, and
  which environments it has reached. Adopted projects carry an *adopted* tag. Each card links
  to the project's **Board** and **Graph**.
- **Delivered**: one timeline of finished builds, delivered change requests and validated
  task sets, newest first.
- **Task sets**: every task-mode output folder, with how many tasks validated and how each
  solver did. Open one for its evidence report.
- **Ctrl K** searches across projects, boards, graphs and work items.

### Kanban board (`/projects/:name/board`)

Every work item in the factory workflow's columns, from Parked and To Do through Human Review,
development, the review gates, to Done. A Jira project shows its stories, bugs and tasks (bugs
first, then by priority; *came back* marks rework). An adopted project run without Jira shows
its change requests, each placed by the gates it has passed. Filter by text or type, hide
empty columns. The board is read-only: make moves under **Your moves** or **Change requests**
on the project page, or on the Jira board.

### Knowledge graph (`/projects/:name/graph`)

The project's code as a graph: files sized by lines and coloured by folder, tests in green,
arrows for imports, tests, routes served and requirements traced. **Folders** collapses it to
one circle per folder. Scroll to zoom, drag to pan or move a node, search to highlight, and
select a node to see what it imports, what imports it, its tests, requirements and symbols, and
everything a change to it would affect. Side lists show the most depended-on files, the most
changed, the files with no direct test, and import cycles. **Build the graph** (or **Rebuild**
when the project has moved past the graph's commit) runs `brownfield/graph.mjs`: it reads the
code only, calls no model and takes seconds, for factory-built and adopted projects alike.

### Start a run (`/new`)

| Mode | Use it for | Input |
|---|---|---|
| **New project** | A fresh build from an idea | Your idea |
| **Change request** | Adding scope to an existing project | The project, plus what should change |
| **Resume** | Continuing an interrupted build | The project |
| **Adopt existing repo** | Bringing in a codebase the factory didn't build (brownfield) | A local path (spaces are fine) or a git URL, plus an optional first change. The factory imports a copy, builds the knowledge graph, and the codebase-analyst reconstructs the requirements, spec and test baseline, then stops at **Checkpoint B** for your approval. The original repo is never written to or pushed |
| **Generate tasks** | Turning a project into validated coding tasks for evaluating AI | The project, plus optional notes. You approve the list and the cost before any model is called |

The page reminds you that runs use your Claude usage. Up to 2 runs can be live at once,
since they share one cluster.

### Run (`/runs/:id`)

The conversation with the factory, plus:

- **The factory is asking**: a question or checkpoint. Answer with **Send answer**,
  **Approve and continue**, or **Send changes**.
- **Allow \<tool\>?**: a permission request for a tool call not already allowed in
  `.claude/settings*.json`. Choose **Allow once**, **Always allow \<tool\> in this run**, or
  **Deny**.
- **Checkpoint B** (adopted projects): the run view opens the analysis, requirements, spec
  and knowledge graph beside the question. Approve with a reply, or with **Approve the
  baseline** under the project's **Change requests**.
- **Waiting for your move**: the factory is at the Human Review gate. **Make your moves in
  Work items →** takes you there.
- *"The factory is working in the background… Nothing is needed from you."* means it's
  safe to walk away.
- **Stop run** cuts the session off, including agents mid-task. You can resume later.

**Runs** (`/runs`) lists every run started from this Console.

### Project (`/projects/:name`)

| Panel | What it shows |
|---|---|
| Stage timeline & approvals | Where the pipeline is and which checkpoints are signed |
| Kanban board / Knowledge graph | Buttons in the header and summary panels; each opens its own page (above) |
| Promotion path | dev → qa → uat → prod, with **Open** per environment. **Set up fixed links** gives bookmarkable `http://<env>.<project>.localhost:8088` addresses; without it, Open starts a temporary tunnel |
| Work items | Live Jira board counts. Views: **Your moves**, **Came back**, **Parked**, **Bugs**, and more. Open any item for its status history |
| Change requests | Adopted projects only: each change request with its status, its stories, delta spec and latest review, and the move it waits for (**Approve the baseline**, **Authorize for build**, **Allow one more rework round**, **Resume delivery**) |
| Waves / Open bugs / Retro flags | Delivery progress and quality signals |
| Developer pool | Current size, and a pending change (*→ N next wave*) |
| Design and documents | Requirements, plan, spec, design docs, the visual prototype, rendered in place |
| Links | Confluence, Jira, Penpot, Bitbucket, Grafana |
| Recent commits | The project's git history |

---

## 4. Your decisions: checkpoints, moves, permissions

The factory never treats silence as approval. Every pause waits for one of these:

| Decision | Where in the Console | Elsewhere |
|---|---|---|
| Approval checkpoints #1–#5, risks, retro | Run view: **Approve and continue** / reply | Terminal, Slack thread |
| Authorize a story (Human Review → In Development) | Project → Work items → **Your moves** | Drag in Jira (not Slack) |
| Unpark a story (Parked → In Development) | **Your moves** → *Return to build* | Drag in Jira |
| Pull a backlog story (To Do → Ready for Development) | **Your moves** | Drag in Jira |
| Move a `factory-manual` item | Open it → **Move this manual item to** | Jira |
| Approve an adopted codebase's baseline (Checkpoint B) | Run view reply, or Project → **Change requests** → *Approve the baseline* | Terminal reply, `node brownfield/change.mjs approve-baseline <project>` |
| Authorize a change request on an adopted project run without Jira | Project → **Change requests** → *Authorize for build* | `node brownfield/change.mjs authorize <project> <id>` in your own terminal (asks you to type the id) |
| Allow one more rework round after the reviewer parked a change | **Change requests** → *Allow one more rework round* | `node brownfield/change.mjs rework <project> <id>` |
| Resume delivery of an approved change parked after merge | **Change requests** → *Resume delivery* | `node brownfield/change.mjs deliver <project> <id>` |
| Tool permission | Run view: **Allow once / Always / Deny** | Terminal prompt |

Each move in the Console is checked against a fresh read of the board. Anything someone
changed in the meantime is refused. The move leaves a *"Moved by a human in the Factory
Console"* comment on the card and is recorded in the project's `state.json`.

The change-request moves of an adopted project are refused to agents: `change.mjs` only
accepts them from a person at a terminal (who types the confirmation) or from the Console,
and the pre-tool-use hook blocks an agent that tries. Each records who made it, and each
further rework round needs its own move. After a move, the factory (or you) runs
`node brownfield/change.mjs build <project> <id>` to carry on.

**Changing team size mid-run:** tell the factory in the run view (for example *"set the
developer pool to 3"*). An increase starts compatible slices in the current wave. A
decrease takes effect at the next wave, so in-flight developers always finish.

---

## 5. Resume and change requests

- **Resume**: Start a run → **Resume** → pick the project. Approved checkpoints aren't
  asked again. If the run stopped mid-build, the board is the source of truth for what was
  built.
- **Change request**: Start a run → **Change request** → pick the project and describe the
  change. You get a short delta interview, delta plan/stories/spec (checkpoints #3–#5 for
  the new work only), a safe refactor pass, then the Human Review gate for the new stories.
  The full test suite re-runs to catch regressions. Nothing is rebuilt from scratch.

---

## 6. Running from the terminal instead

```powershell
cd factory
claude
```

```
/factory "A booking app for a small dental clinic"
```

The flow is identical: the same pre-flight, checkpoints and gates. Type answers in the
terminal and drag cards in Jira at the Human Review gate. Running `/factory` with an
existing project in `output/` offers **resume / change / new**.

You can keep the Console open alongside a terminal run to watch progress and make board
moves. It shows any project in `output/`.

### Brownfield and task mode from the terminal

```
/factory adopt <path-or-git-url> ["first change"]
/factory tasks <project>
```

The same flows run as plain scripts, without the orchestrator:

| Command | What it does |
|---|---|
| `node brownfield/adopt.mjs <path-or-url> <slug> [--out <dir>] [--strip a,b] [--agent <file>]` | Imports a copy to `output/<slug>` (origin renamed to `upstream`, never pushed to; `--out` picks another parent folder, but `change.mjs` and the Console only work on projects in `output/`), builds the knowledge graph, runs the codebase-analyst and writes `.factory/`. `--strip` removes paths from the copy first (for example planning documents) |
| `node brownfield/change.mjs approve-baseline <slug>` | Records Checkpoint B |
| `node brownfield/change.mjs plan <slug> "<request>"` | story-writer + spec-writer, then the change waits in Human Review |
| `node brownfield/change.mjs authorize|rework|deliver <slug> <id>` | Your moves (above). Run them yourself; agents are refused |
| `node brownfield/change.mjs build <slug> <id>` | developer → integration gate → reviewer → merge → deploy dev → QA → UAT → prod (local QA only for projects that don't deploy) |
| `node brownfield/graph.mjs build <repo>` / `impact <repo> <file>...` | Rebuild the knowledge graph / list what depends on the given files |

The integration gate of a change: the full suite with no regressions against the baseline
taken at planning (tests already failing then are not blamed), at least one new test, every
new developer test failing on the pre-change code and passing with the change, and ≥ 90% of
the changed executable lines covered with the total not falling below the baseline (or 90%).
A new test file that cannot load on the pre-change code (it imports something the change
adds) counts as red as a whole; the reviewer's test audit checks those tests one by one.
Two fix attempts, then the change is parked. The reviewer gets one fix round; after that,
only a human's **rework** move starts another.

---

## 7. Day-to-day operations

| Task | Command |
|---|---|
| Start / stop the Console | `console\start.cmd` / close its window |
| Free the cluster's 6 GB | `minikube stop` (next deploy restarts it) |
| Cluster status of a project | `powershell -File .claude/cicd/cicd.ps1 status <project>` |
| Fixed environment links | `powershell -File .claude/cicd/cicd.ps1 gateway start` (or **Set up fixed links**) |
| Stop the shared gateway | `powershell -File .claude/cicd/cicd.ps1 gateway stop` |
| Remove one environment | `powershell -File .claude/cicd/cicd.ps1 undeploy <project> <env>` |
| Penpot on / off | `docker compose -p penpot -f .claude/penpot/docker-compose.yaml start` / `stop` |
| Toggle a feature flag | Unleash UI (NodePort 30242), or `.claude/unleash/unleash.ps1`. Production flips are human-only |

**Where things live**

| Path | Contents |
|---|---|
| `output/<project>/` | The generated project (its own git repo) |
| `output/<project>/.factory/state.json` | Resumable pipeline state, approvals, the move audit |
| `output/<project>/.factory/` | Requirements, plan, spec, risk register, reviews, security and QA records |
| `output/<project>/.factory/knowledge-graph.{md,html,json}` | The knowledge graph of the code (open the `.html` in a browser) |
| `output/<project>/.factory/project.json` | Adopted projects: the project profile (language, folders, test runner, coverage tool, a coverage waiver) |
| `output/<project>/.factory/test-baseline.json` | Adopted projects: the test baseline from adoption |
| `output/<project>/.factory/changes/<id>/` | Adopted projects: one change request (stories, delta spec, baseline, reviews, blast radius, `run.log`) |
| `output/<project>-tasks/` | Task mode: the config, the task bundles and `evidence/REPORT.md` |
| `factory-audit.log` | Every tool call made during runs (gitignored) |
| `console/api/.data/` | Console run history and `authorizations.log` |
| `.claude/feedback/` | Retrospective feedback that agents learn from |

---

## 8. Reference: replies the factory understands

| Reply | Where | Effect |
|---|---|---|
| `yes` / `continue` | Any checkpoint | Approve (after re-reading Confluence for your edits) |
| *any description* | Any checkpoint | Request changes; the agent re-runs |
| `skip jira`, `skip confluence`, `skip bitbucket`, `skip grafana`, `skip slack`, `skip penpot`, `skip posthog`, `skip security`, `skip deploy` | Pre-flight | Run without that integration |
| `install` / `partial` | Security pre-flight | Install missing scanners / run only the available ones |
| `yes` / `no` / `recommend` | Feature-flag question (Phase 1.7) | Opt into Unleash flags, opt out, or let the PM decide |
| `skip flags` | Phase 4 start | Use the plan's default flag values without Unleash |
| `skip lighthouse` | Wave gate | Skip Lighthouse for projects without a web surface |
| `skip refactor` | Change request | Skip the pre-batch tech-debt pass |

For what each phase and agent does, see [factory-overview.md](factory-overview.md) and
[CLAUDE.md](../CLAUDE.md).
