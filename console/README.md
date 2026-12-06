# Forgeline Console

Forgeline is the Software Factory's product name. This is its local web UI (called the Factory Console in the
factory's own docs and agent instructions). It uses the Forgeline name, mark and type (Space Grotesk / Inter /
JetBrains Mono, bundled locally via `@fontsource`, so it works offline); the colours are the Console's own.
The mark (five bars forming an F, with a blue dot beside the middle bar) comes from
[`docs/brand/`](../docs/brand/): the title bar draws it as inline SVG in the theme's ink and accent,
and the browser tab uses `web/public/favicon.svg` (with `favicon.ico`, `icon-32.png` and
`apple-touch-icon.png` generated from the same geometry). Every page's tab title is
**Forgeline**. It shows every project under `output/` and lets you
start, resume and steer `/factory` runs from the browser instead of a terminal.

New here? Start with [Installation](../docs/installation.md) and
[Running the factory](../docs/running-the-factory.md).

## Start it

Double-click `start.cmd`, or:

```
npm run setup    # first time only
npm run build
npm start        # http://localhost:4310
```

Runs are driven through the Claude Agent SDK, which uses the Claude Code sign-in on this
machine. Sign in once before the first run: open a terminal, run `claude`, then `/login`
(or start the console with `ANTHROPIC_API_KEY` set).

## What it does

| Screen | Shows |
|---|---|
| Portfolio | Every project (built from an idea, or adopted): pipeline stage, stories, open bugs, waves, which environments it has reached, and any run waiting for you. Below the cards: **Delivered** (finished builds, delivered change requests and validated task sets, newest first) and **Task sets** (each with its validated count and solver results) |
| Kanban board | `/projects/:name/board`: every work item in the workflow's columns, To Do to Done. A Jira project shows its stories, bugs and tasks (bugs first, then priority, with a *came back* marker); an adopted project run without Jira shows its change requests, placed by the gates each has passed. Read-only: moves stay under Your moves / Change requests or on the Jira board |
| Knowledge graph | `/projects/:name/graph`: the project's files as an interactive graph (imports, tests, routes served, requirements traced), or its folders. Zoom, pan, drag, search; select a node for what it imports, what imports it, its tests, requirements, symbols, and what a change to it would affect. **Build the graph** / **Rebuild** runs `brownfield/graph.mjs` (no model calls, seconds); a stale graph is flagged when the project has moved past the commit it was built from |
| Task set | `/tasks/:name`: a task-mode output folder's numbers and its evidence report |
| Project | Stage timeline, approvals, the promotion path with an **Open** link to each environment the build reached, live Jira board counts, waves, open bugs, links to Confluence / Jira / Penpot / Bitbucket / Grafana, the planning documents, recent commits |
| Start a run | **+ New run**: a new project from an idea, adopt an existing codebase (brownfield, with Checkpoint B), or a change request on an existing project. Resume is reached from a project's **Resume build** button. Task sets are made with `/factory tasks` or `taskmode/` |
| Run | The conversation with the factory, with a live panel while it works. Approval checkpoints, interview questions (shown as a form with choices and defaults) and permission requests are answered here |
| Setup | `/setup` (gear in the left bar; its badge counts required tools and recommended integrations still missing): the prerequisites with their detected versions, every integration (Jira, Confluence, Bitbucket, Grafana, Penpot, Slack, PostHog, Unleash, CI/CD) with Required / Recommended / Optional, what is missing, a form, **Save** and **Test** (each integration's own `test` command), **Services** (what has to be running: Docker engine, minikube cluster, Tekton, the environment gateway, the Unleash server and the Penpot server; cluster states come from `cicd.ps1 test` and `cicd.ps1 gateway status`, capped at 45 s with the whole process tree ended on timeout, so a stuck cluster reads "did not answer" instead of hanging; **Start** is offered only when what a service needs is up, otherwise the card says what to do), and tooling checks (Mermaid, security scanners, Lighthouse, help screenshots). The **Penpot server** shows Running when its API answers at http://localhost:9001 (not just the page: the backend takes a minute or two to boot), with **Open**, and **Start** when it is down (`docker compose up -d`, then waits up to five minutes for it to answer). **Install** buttons appear on missing tools: Node.js, Git, Docker Desktop, minikube, kubectl, Java and Python through `winget`, Claude Code through `npm install -g`, Mermaid with `npm ci`, and the security scanners (Gitleaks, Trivy, Semgrep, ZAP with its Java runtime). The commands are fixed on the server (the page sends only which item), one install runs at a time with live progress and output, steps already installed are skipped, and the page asks before anything runs. Tools already installed show **Update** only when a newer version exists (asked of winget per package and of npm for Claude Code only when you press **Check for updates**; the page then shows that answer until you check again), otherwise *Up to date*, or *Installed outside winget* for a tool winget cannot update. Update runs `winget upgrade`, `npm install -g …@latest` or `pip install --upgrade`. Windows may ask you to allow an installer. Settings are written to the gitignored `.claude/<id>/config.local.ps1`, changing only the lines edited; secrets are never sent back to the browser |

## How it fits the factory's rules

- The console only relays. Every approval checkpoint still stops and waits; no reply is never approval.
- It moves a Jira card only for the moves the factory leaves to a human
  ([decision 0004](../docs/decisions/0004-human-moves-in-the-console.md)), listed under
  **Your moves** in the Work items panel:

  | Move | From → To | Items |
  |---|---|---|
  | Authorize for build | Human Review → In Development | Story, Task |
  | Return to build | Parked → In Development | Story, Task, Bug |
  | Pull into the next planning pass | To Do → Ready for Development | Story |
  | Manual item | any status Jira allows | items labelled `factory-manual` |

- An adopted (brownfield) project run without Jira has a **Change requests** panel on its
  page instead: **Approve the baseline** (Checkpoint B), **Authorize for build**, **Allow one
  more rework round** (after the reviewer parked a change) and **Resume delivery** (an
  approved change parked after merge). The server re-decides each move from a fresh read of
  `state.json` and records it through `brownfield/change.mjs`, which accepts these moves
  only from a person at a terminal or from the console. A run waiting for the move is told.
- **Adopt existing repo** takes a local path (spaces are fine) or a git URL
  (https://, git@ or ssh://) and works on a copy; the original is never pushed to.

  Tick the items and confirm "Move selected", or open a manual item and choose where it goes.
  That is your move, made here instead of by dragging the card. The server decides each item's
  move from a fresh read of the board, refuses anything else (including an item someone moved
  in the meantime), comments "Moved by a human in the Factory Console" on each card, records the
  move in the project's `state.json`, and logs every move and refusal to
  `api/.data/authorizations.log`.
- Rework is shown even though it never stays on the board
  ([decision 0007](../docs/decisions/0007-review-and-rework-visibility.md)). The coordinator picks a
  rejected story up within seconds, so Return to Development is almost always empty. The console
  marks every story that was ever sent back from a review stage (**Came back**, with its own view),
  and opening one shows each rejection with the agent's reason and the story's full status
  timeline, read from Jira's history (`jira.ps1 history`). Moves into Return to Development at the
  Human Review gate are a human's own and are not counted. Any other story has a **Show status
  history** button.
- Environment links ([decision 0005](../docs/decisions/0005-environment-links-in-the-console.md))
  go through `cicd.ps1`; the console itself never calls `kubectl`. With the shared gateway up
  (`cicd.ps1 gateway start`, or **Set up fixed links** on a project page), each environment has a
  fixed, bookmarkable address `http://<env>.<project>.localhost:8088`. Without it, **Open** starts
  a direct tunnel (`cicd.ps1 open`) on a random loopback port. The console closes its direct
  tunnels when it stops; the gateway is shared by every project and keeps running
  (`cicd.ps1 gateway stop` ends it).
- Slack `ask` keeps working alongside it; whichever channel you answer in wins.
- Tool calls not already allowed in `.claude/settings*.json` ask for permission in the run view.
  The factory's `pre-tool-use` hook still runs on every call.
- Project status is read from `output/*/.factory/state.json` and `.jira/tickets.json`. The Jira board
  is a read-only `jira.ps1 search`, cached for a minute. Environments come from the promotion record
  in the state file, not a live cluster check.

## Layout

- `api/` - Node + Express. `projects.ts` normalises state files, `board.ts` reads Jira, `kanban.ts`
  lays work items out as a board, `graph.ts` reads and builds the knowledge graph, `portfolio.ts`
  collects deliveries and task sets from `output/`, `runs.ts` owns Agent SDK sessions,
  `server.ts` serves the API, the event stream and the built UI.
- `web/` - Angular (standalone components, signals).

The server binds to `127.0.0.1` only, rejects foreign `Host` headers and requires a custom header
on writes, because it can launch agents that run code on this machine. Do not expose it on a network.

## Settings (environment variables)

| Variable | Default | Purpose |
|---|---|---|
| `FACTORY_CONSOLE_PORT` | `4310` | Port |
| `FACTORY_CONSOLE_MAX_RUNS` | `2` | Concurrent live runs (they share one 6GB cluster) |
| `FACTORY_ROOT` | two levels up | Factory checkout to drive |
| `FACTORY_CONSOLE_DATA` | `api/.data` | Where run history is kept |

## Development

API changes need a server restart; web changes only a browser refresh. When the running server is
older than its code on disk (a file under `api/src` changed after it started, or it predates
`/api/server`), every page shows a **Restart the Console server** banner, because the page may call
routes the old process does not have.

`npm run dev:api` and `npm run dev:web` (http://localhost:4200, proxied to the API).
