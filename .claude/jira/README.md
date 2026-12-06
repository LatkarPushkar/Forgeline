# Factory ↔ Jira Integration

The factory mirrors the exact Agile process a real software team follows: work is
tracked in **Jira** as **Epics → Stories → Sub-tasks** on one continuous **Kanban backlog**,
and moved across a **board** (To Do → Ready for Development → Human Review → In Development → Code Review → QA Review → PM Review → Done, plus a `Parked` human-decision column) as the build
agents do their work.

All Jira calls go through one script: **`.claude/jira/jira.ps1`** (REST API v3 +
Agile API v1.0). Nothing else in the factory talks to Jira directly.

---

## One-time setup

### 1. Create an API token
Go to <https://id.atlassian.com/manage-profile/security/api-tokens> → **Create API token**.
Copy it (you won't see it again).

### 2. Add credentials
Copy the example config and fill it in:

```powershell
cd C:\Users\PushKar\Desktop\factory\.claude\jira
Copy-Item config.local.ps1.example config.local.ps1
notepad config.local.ps1
```

Set:
| Variable | Example | Notes |
|---|---|---|
| `JIRA_SITE` | `https://acme.atlassian.net` | No trailing slash |
| `JIRA_EMAIL` | `you@acme.com` | Your Atlassian login |
| `JIRA_API_TOKEN` | `ATATT3x...` | The token from step 1 |
| `JIRA_PROJECT_KEY` | `PROJ` | Fallback project only — see below |

`config.local.ps1` is gitignored — it is never committed.

### Agent attribution
Every writing command accepts `-Agent <name>` (the factory always passes it):
creates add a `factory-agent-<name>` label + description byline, transitions
add an attribution comment, comments get a `[factory agent: <name>]` prefix.
Filter the board by `factory-agent-*` labels to see who did what.

### Reference links (Jira as the single navigation hub)
Every issue-creating command also accepts `-Refs "Label=url;Label2=url2"`, which
appends a sentinel-delimited **Reference Links** block to the description — the
Confluence pages, the UX visual prototype, the Penpot canvas, the repo, the
dashboards — as REAL clickable links (URLs in descriptions and comments are
auto-linked now, and `[label](url)` works too). Refresh the block later, when
more documents exist, with:

```powershell
# one issue, or a comma-separated list
.\jira.ps1 link-refs ECMS-12 "Requirements=https://.../Requirements" "Visual Prototype=https://claude.ai/public/artifacts/..."
# or every issue a JQL matches (what the factory runs after each publish milestone)
.\jira.ps1 -Project ECMS link-refs "project=ECMS AND status != Done" -Refs "Requirements=https://...;Technical Specification=https://..."
```

`link-refs` is idempotent — it REPLACES the block rather than appending another,
so re-running it is how the factory keeps links current across the whole backlog. A
url of `MISSING` (what `confluence.ps1 page-url` prints for a page that does not
exist yet) is skipped, so an unpublished document is simply absent until the next
refresh. Only the sentinel-delimited nodes are rewritten: anything a human added
to the description — panels, lists, notes — survives untouched.

### Per-project workspaces
The factory creates **one Jira project per generated project** (a dedicated
workspace: own board, epics, continuous backlog) via `jira.ps1 ensure-project "<name>" <KEY>`
and passes `-Project <KEY>` on every subsequent call. `JIRA_PROJECT_KEY` is used
only when no `-Project` is given (e.g. `test`) or as the fallback when project
creation fails. **Creating projects requires site-admin / Create-Projects
permission** for the API token's account — without it, the factory warns and
falls back to `JIRA_PROJECT_KEY`. New projects are **company-managed** Kanban
(`gh-kanban-template`, board auto-created) and automatically receive the SHARED
site-level **"Software Factory Workflow"** via its scheme (created once by
`jira.ps1 ensure-workflow`) — statuses/transitions need zero per-project setup;
`jira.ps1 -Project <KEY> setup-board` maps the 10 statuses to board columns, and
only the Epic swimlanes are a one-time UI step. Set
`JIRA_PROJECT_STYLE=team` to restore the old team-managed behavior.

### 3. Make sure the project has a Kanban board
The factory runs **no sprints** — one continuous backlog, cards pulled by
priority and readiness — so projects are created from the **Kanban** template
and there is no sprint object to manage. In Jira: **Project → Board**. Both
project styles the factory creates ship with one. Epic→Story and
Story→Sub-task links use the unified `parent` field (works on company-managed
and team-managed alike on today's Jira Cloud).

### 4. Verify the connection
```powershell
.\jira.ps1 test
```
Expected: `OK — authenticated as <you> ...`. Fix any credential errors before
running `/factory`.

---

## Command reference

| Command | What it does |
|---|---|
| `jira.ps1 test` | Verify credentials |
| `jira.ps1 create-epic "<summary>" "<desc>"` | Create an Epic → prints key |
| `jira.ps1 create-story "<summary>" "<desc>" [EPIC-KEY]` | Create a Story (optionally under an epic) → prints key |
| `jira.ps1 create-task "<summary>" "<desc>" EPIC-KEY` | Create a standalone **Task** (infra/chore, sibling of Story) under an Epic → prints key |
| `jira.ps1 create-subtask "<summary>" "<desc>" STORY-or-TASK-KEY` | Create a Sub-task under a Story or Task → prints key |
| `jira.ps1 create-bug "<summary>" "<desc>" [STORY-KEYS,csv] -Epic EPIC-KEY -Fr .. -Odc ..` | Create a Bug. Story-level → Relates-link the stories; epic-level (integration) → `-Epic` parents it under the epic |
| `jira.ps1 ensure-workflow` | **One-time per Jira site** (admin): creates the 10 global statuses + the saved site-level **"Software Factory Workflow"** + its scheme; every company-managed factory project shares it (auto-attached by `ensure-project`) |
| `jira.ps1 board-url` | Print the board's real URL (needs `-Project`). Company-managed boards are under `/jira/software/c/projects/KEY/boards/<id>`, team-managed under `/jira/software/projects/KEY/boards/<id>`; a hand-built `.../projects/KEY/boards` is a 404. Prints `/browse/KEY` if the project has no board yet |
| `jira.ps1 statuses` | List the project's board statuses (needs `-Project`) |
| `jira.ps1 clean-statuses` | Delete ORPHANED project-scoped statuses (created but never attached to the board). Safe — Jira refuses to delete any status still bound to a workflow |
| `jira.ps1 ensure-status "<name>" [TODO\|IN_PROGRESS\|DONE]` | Best-effort add a workflow status (board statuses: Ready for Development / Human Review / In Development / Code Review / QA Review / PM Review / Parked); prints UI steps if the team-managed board needs a manual column |
| `jira.ps1 ensure-fields` | Best-effort create the 3 custom fields (Expected Tokens, RTM Tag, Source) → prints `JIRA_FIELD_*` ids for config.local.ps1 + UI wiring steps |
| `jira.ps1 link-refs <KEY[,KEY]\|"<jql>"> "Label=url" …` | Write/refresh the **Reference Links** block on an issue's description (or every issue a JQL matches) → clickable links to Confluence / the UX prototype / Penpot / the repo. Idempotent; skips `MISSING` urls; preserves human edits |
| `create-* … -Refs "Label=url;Label2=url2"` | Stamp the same block at creation time, so a story is never on the board without its links |
| `create-* … -Source AI\|Manual` | Marks work source → `factory-ai-generated`/`factory-manual` label (+ Source field). Developer agent works AI items only. Default = AI (stories, tasks, sub-tasks, AND bugs) |
| `jira.ps1 backfill-label <label> [jql]` | Add a label to every matching issue (merging; default scope = all non-Epic in the project). Used to retrofit `factory-ai-generated` onto pre-existing issues |
| `jira.ps1 transition <KEY> "<status>"` | Move a ticket (e.g. "In Development", "QA Review") |
| `jira.ps1 comment <KEY> "<text>"` | Add a comment |
| `jira.ps1 info <KEY>` | Show summary + status |
| `jira.ps1 board` | Print the project's board id |
| `jira.ps1 search "<jql>" [max]` | Status-only board glance (one line per issue) — how the coordinator reads the backlog |
| `jira.ps1 estimate [jql]` | Roll up the token estimate from `size-*` labels |

> **No sprint commands.** `create-sprint` / `add-to-sprint` / `start-sprint` /
> `close-sprint` / `active-sprint` were removed when the factory moved to
> Kanban. Issues appear on the board the moment they are created, and the
> ceremonies that used to hang off a sprint boundary (retrospective, tech-debt
> paydown) now fire on cadence rules — see CLAUDE.md "Cadence-Based Ceremonies".

---

## How it plugs into `/factory`

| Pipeline point | Jira action |
|---|---|
| After **Approval #2** (stories) | Create Epics + Story tickets straight onto the backlog |
| After **Approval #3** (spec) | Break each story into Sub-tasks |
| Stories approved (Phase 2.5) | P0+P1 (Release 1): To Do → **Ready for Development**; P2 stays in To Do |
| Planning package complete (Step 4b.9) | → **Human Review** — the human reviews requirements/research/UI-UX/architecture/release-planning docs |
| **HUMAN moves the story (manually)** | → **In Development** — the build authorization; the factory NEVER performs this move and only dispatches stories sitting here (AI-generated items only) |
| Wave PR opened | → **Code Review** (reviewer reviews the PR) |
| Promoted to qa → uat | → **QA Review** → **PM Review** (gate approve/reject comments) |
| Gate rejected | → back to **In Development** (fix on the same branch, re-earn every gate) |
| Fix budget exhausted OR token spend > 125% of estimate | → **Parked** (comment: reason + est vs actual + additional tokens to complete). Human unparks by dragging to In Development |
| Live in **prod** | → **Done** |
| **Phase 5** report | Print the board URL and a ticket summary |

The Story → Jira-key mapping for each run is saved to
`output/{project}/.jira/tickets.json` so re-runs and status updates stay in sync.

## Status names

Jira workflows differ per project. The factory's board uses these status
names: **To Do**, **Ready for Development**, **Human Review** (the human
authorization gate — ONLY the human moves stories out of it, into In
Development), **In Development**, **Code Review**, **QA Review**, **PM Review**,
**Done**, plus **Return to Development** (the rework lane — auto-dispatched
first, before bugs and new work) and **Parked** (the human decision queue — never
auto-dispatched; unpark by moving it to In Development in Jira or the Factory
Console). `jira.ps1 ensure-workflow` creates all 10 once per site and
`setup-board` maps them to columns; legacy team-managed boards (via
`ensure-status`) may need the columns added in the UI. If your board
uses different column names, the `transition` command lists the valid options in
its error — tell me the real names and I'll update the mapping in
`.claude/skills/factory/SKILL.md`.
