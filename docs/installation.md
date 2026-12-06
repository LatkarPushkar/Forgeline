# Installing the Software Factory

This guide takes a Windows 11 machine from nothing to a factory that can run a full build:
the Factory Console (the web UI), Claude Code, the local Kubernetes cluster, and the
external services the pipeline publishes to.

When you're done, see [Running the factory](running-the-factory.md).

> **Most of this is optional.** Only steps 1–3 are required. Every integration in step 5
> can be skipped at run time by replying `skip <tool>` (for example `skip penpot`), and the
> pipeline still runs. Start minimal and add integrations as you need them.

---

## Contents

1. [Machine requirements](#1-machine-requirements)
2. [Core tools](#2-core-tools-required)
3. [Get the factory and start the Console](#3-get-the-factory-and-start-the-console-required)
4. [Local cluster (minikube)](#4-local-cluster-minikube--recommended)
5. [Integrations](#5-integrations-optional-each-skippable)
6. [Verify everything](#6-verify-everything)
7. [Troubleshooting](#7-troubleshooting)

---

## 1. Machine requirements

| | Minimum | Notes |
|---|---|---|
| OS | Windows 11 (Home is fine) | Scripts are Windows PowerShell 5.1. Home has no Hyper-V, so minikube uses the Docker driver on WSL2 |
| RAM | 16 GB | The cluster takes a fixed **6 GB / 2 CPU**. That leaves roughly 9–10 GB for Windows, Docker Desktop, Penpot and your own work |
| Disk | ~30 GB free | Docker images, the minikube node, node_modules for generated projects |
| Network | Required | Claude, Atlassian, Bitbucket, Grafana Cloud, image and package downloads |
| Accounts | Claude (Pro/Max/Team or API key) | Others are optional, see step 5 |

---

## 2. Core tools (required)

Run these in a PowerShell window. `winget` ships with Windows 11.

```powershell
winget install -e --id Git.Git                 # also provides Git Bash (used by the Tekton build engine)
winget install -e --id OpenJS.NodeJS.LTS       # Node 20.19+ or 22.12+ (Angular 21 needs one of these)
npm install -g @anthropic-ai/claude-code      # run after Node is on PATH (new terminal)
```

The native Claude Code installer works too; set `FACTORY_CLAUDE` to the binary if it is
not on PATH.

**For brownfield adoption and task mode** on codebases in other languages, install that
language's toolchain and its coverage tool, so the 90% coverage gate can measure:

| Codebase | Needs on PATH | Coverage |
|---|---|---|
| JavaScript / TypeScript | Node (above) | `@vitest/coverage-v8` or Jest's built-in coverage, in the project |
| Python | `python` (Windows) or `python3`; `FACTORY_PYTHON` overrides | `pip install coverage` (or `pytest-cov`) |
| Go | `go` | built in (`-coverprofile`) |
| Java / C# / other | the project's own test command, writing JUnit XML | none built in: record a waiver in `.factory/project.json` |

Open a **new** terminal so the PATH picks them up, then check:

```powershell
git --version
node -v          # v20.19 or newer
claude --version
```

### Sign in to Claude

The factory runs on your Claude Code sign-in, both from the terminal and from the Console.

```powershell
claude
```

Inside Claude Code, type `/login` and follow the browser prompt, then `/exit`.

If you'd rather use an API key, set `ANTHROPIC_API_KEY` in the environment before
starting the Console. Runs use your Claude usage either way, and a full build is a large
amount of it.

### Allow local PowerShell scripts

Every integration is a `.ps1` script. The factory calls them with
`-ExecutionPolicy Bypass`, so no change is strictly needed. If you want to run them by
hand without that flag:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

---

## 3. Get the factory and start the Console (required)

```powershell
git clone <your-factory-repo-url> factory
cd factory
```

### Start the Factory Console

The Console is the web UI for the factory. You can start runs, answer checkpoints and
move stories from it instead of a terminal.

**Easiest:** double-click `console\start.cmd`. The first launch installs dependencies and
builds the UI (a few minutes). After that it opens **http://localhost:4310** in your browser.

**From a terminal:**

```powershell
cd console
npm run setup    # first time only: installs api/ and web/ dependencies
npm run build    # builds the Angular UI into web/dist
npm start        # serves the API + UI on http://localhost:4310
```

Leave that window open while you use the Console. Closing it stops the server, and any
run it's driving. You can reopen the session later from **Runs**.

Console settings (environment variables, all optional):

| Variable | Default | Purpose |
|---|---|---|
| `FACTORY_CONSOLE_PORT` | `4310` | Port |
| `FACTORY_CONSOLE_MAX_RUNS` | `2` | Concurrent live runs (they share one 6 GB cluster) |
| `FACTORY_ROOT` | the checkout | Which factory checkout to drive |
| `FACTORY_CONSOLE_DATA` | `console/api/.data` | Run history |

> **Security note.** The Console binds to `127.0.0.1` only and refuses foreign `Host`
> headers, because it launches agents that run code on this machine. Don't expose it on
> a network or put it behind a tunnel.

At this point you can already open the Console and look around. With nothing else
configured, a run works but skips every integration.

### Mermaid renderer (for diagrams in Confluence)

```powershell
npm --prefix .claude/mermaid install
```

Without it, diagrams are published to Confluence as code blocks instead of pictures.

---

## 4. Local cluster (minikube), recommended

The factory deploys every project to four environments (`dev`, `qa`, `uat`, `prod`) in a
local minikube cluster. Skip this section and reply `skip deploy` at run time if you
only want the code.

One elevated pass and one reboot:

```powershell
# Elevated PowerShell (Run as administrator)
wsl --install --no-distribution
winget install -e --id Docker.DockerDesktop
winget install -e --id Kubernetes.minikube
winget install -e --id Kubernetes.kubectl
```

1. **Reboot** (WSL2 requires it).
2. Start **Docker Desktop** once, accept the license, keep *Use the WSL 2 based engine*
   on, and wait until `docker info` works.
3. Create the cluster. It's **6 GB, not 4**: the four environments, the platform services
   and the in-cluster builds all share it, and a 4 GB node has been starved to death by a
   single build.

   ```powershell
   minikube start --driver=docker --memory=6144 --cpus=2
   ```

4. Optional cluster add-ons:

   ```powershell
   # Tekton engine: builds run inside the cluster (otherwise the host docker path is used)
   kubectl apply -f https://storage.googleapis.com/tekton-releases/pipeline/latest/release.yaml
   minikube addons enable registry

   # Feature flags (Unleash) - only needed for projects that opt into flags
   powershell -ExecutionPolicy Bypass -File .claude/cicd/cicd.ps1 flags

   # Fixed environment addresses: http://<env>.<project>.localhost:8088
   powershell -ExecutionPolicy Bypass -File .claude/cicd/cicd.ps1 gateway start
   ```

   You can also set up the gateway later from the Console: **Set up fixed links** on a
   project page.

5. Verify:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .claude/cicd/cicd.ps1 test
   ```

   Expect `OK - CI/CD ready`. A `STOPPED` cluster line is fine, since deploys start it. A
   `MISSING - GRAFANA_PROM_*` line is also fine: deploys run, and only metric shipping is
   skipped.

When you aren't building, `minikube stop` frees the 6 GB.

Full details, engines and troubleshooting: [`.claude/cicd/README.md`](../.claude/cicd/README.md).

---

## 5. Integrations (optional, each skippable)

Every integration follows the same pattern:

1. Copy the example config: `Copy-Item .claude/<tool>/config.local.ps1.example .claude/<tool>/config.local.ps1`
2. Fill in the values in Notepad.
3. Run the tool's `test` command and look for the `OK` line.

All `config.local.ps1` files are gitignored, so credentials are never committed.
Credentials are never passed on a command line either.

| Integration | What you get | Accounts & values | Verify | Full guide |
|---|---|---|---|---|
| **Jira Cloud** | Epics → Stories → Sub-tasks on a Kanban board; the Human Review gate | Atlassian API token: `JIRA_SITE`, `JIRA_EMAIL`, `JIRA_API_TOKEN`, `JIRA_PROJECT_KEY` | `jira.ps1 test` | [jira](../.claude/jira/README.md) |
| **Confluence Cloud** | One space per project, every document published | Reuses the Jira credentials | `confluence.ps1 test` | [confluence](../.claude/confluence/README.md) |
| **Bitbucket Cloud** | Private repo per project, story-sized PRs, Pipelines CI | `BITBUCKET_WORKSPACE`, `BITBUCKET_USERNAME`, `BITBUCKET_APP_PASSWORD` (token **with `pullrequest` read+write**) | `bitbucket.ps1 test` | [bitbucket](../.claude/bitbucket/README.md) |
| **Grafana Cloud** (free tier) | Pipeline telemetry, agent cost, app dashboards | Stack URL, `glsa_` service-account token, Loki push creds; optional `GRAFANA_PROM_*` for app metrics | `grafana.ps1 test` | [grafana](../.claude/grafana/README.md) |
| **Slack** | Checkpoint pings you can answer from your phone | Slack app (`chat:write` + `channels:history`), bot invited to the channel: `SLACK_BOT_TOKEN`, `SLACK_CHANNEL` | `slack.ps1 test` (expect 3 OK lines) | [slack](../.claude/slack/README.md) |
| **Penpot** (self-hosted) | Design docs as editable boards | Docker Compose stack + a local profile: `PENPOT_URL`, `PENPOT_EMAIL`, `PENPOT_PASSWORD` | `penpot.ps1 test` | [penpot](../.claude/penpot/README.md) |
| **PostHog Cloud** | Product analytics in generated apps (uat/prod only) | Free account, `phc_` project key | `posthog.ps1 test` | [posthog](../.claude/posthog/README.md) |
| **Security scanners** | Gitleaks, Semgrep, Trivy, OWASP ZAP gate | Local installs (below) | `scan.ps1 test` | [security](../.claude/security/README.md) |

All `test` commands are run as
`powershell -ExecutionPolicy Bypass -File .claude/<tool>/<tool>.ps1 test`
(the security one is `.claude/security/scan.ps1 test`).

### Jira: one-time site setup

Run once per Atlassian site with an admin account. It creates the 10 shared statuses
and the "Software Factory Workflow" that every factory project uses:

```powershell
powershell -ExecutionPolicy Bypass -File .claude/jira/jira.ps1 ensure-workflow
```

The token's account needs **Create Projects** (site-admin) permission so the factory can
create one Jira project per build. Without it, everything lands in `JIRA_PROJECT_KEY`.

Each project is a **company-managed Kanban** project. There are no sprints and no
Scrum board. The factory sets up the board columns itself (`jira.ps1 setup-board`).
The one manual step is swimlanes: *Board settings → Swimlanes → Epics*. It takes a
minute, there is no API for it, and the factory reminds you when it's time.

### Penpot: start the stack

```powershell
docker compose -p penpot -f .claude/penpot/docker-compose.yaml up -d
```

Open http://localhost:9001, register a profile (email verification is off locally), and
put those credentials in `.claude/penpot/config.local.ps1`. Penpot cloud doesn't work: its
bot challenge blocks script access.

### Security scanners

```powershell
winget install -e --id Gitleaks.Gitleaks
winget install -e --id AquaSecurity.Trivy
winget install -e --id Python.Python.3.12; pip install semgrep
winget install -e --id EclipseAdoptium.Temurin.21.JRE; winget install -e --id ZAP.ZAP
```

You can also let the factory install them: at the security pre-flight, reply `install`.
A missing scanner is reported as SKIPPED, never as clean.

### Lighthouse / Playwright

These need no setup. They run through `npx`, and Lighthouse uses Playwright's Chromium or
Microsoft Edge. A missing toolchain is recorded as SKIPPED.

---

## 6. Verify everything

Run every check in one go from the factory folder. Each line should end in `OK` for the
integrations you configured:

```powershell
foreach ($t in 'jira','confluence','bitbucket','grafana','slack','penpot','posthog') {
  Write-Host "== $t"; powershell -ExecutionPolicy Bypass -File ".claude/$t/$t.ps1" test
}
Write-Host "== security"; powershell -ExecutionPolicy Bypass -File .claude/security/scan.ps1 test
Write-Host "== cicd";     powershell -ExecutionPolicy Bypass -File .claude/cicd/cicd.ps1 test
```

You don't have to reach all-green. The factory runs the same checks at the start of every
run (the *pre-flight*) and offers `skip <tool>` for anything that isn't ready.

Optional one-time Grafana step, which provisions the shared pipeline dashboard:

```powershell
powershell -ExecutionPolicy Bypass -File .claude/grafana/grafana.ps1 setup-dashboards
```

---

## 7. Troubleshooting

| Symptom | Fix |
|---|---|
| `start.cmd` says *Setup failed* | Check `node -v` (needs 20.19+). Delete `console/web/node_modules` and retry |
| Console opens but runs fail to start | Claude isn't signed in. Run `claude`, then `/login`, or set `ANTHROPIC_API_KEY` |
| Port 4310 in use | `$env:FACTORY_CONSOLE_PORT = 4320; npm --prefix console start` |
| A tool shows `MISSING` right after `winget install` | Open a fresh terminal. `cicd.ps1` also probes the usual install folders itself |
| `NOT RUNNING - docker daemon` | Start Docker Desktop and wait for it to settle |
| Cluster unresponsive during builds | Make sure it was started with `--memory=6144`. `minikube stop; minikube start` |
| Jira `ensure-project` permission error | The token's account needs Create Projects; otherwise the run falls back to `JIRA_PROJECT_KEY` |
| Bitbucket PR probe returns 403 | The token is missing the `pullrequest` read+write scope |
| Slack third check is a `WARN` | Add the history scope, reinstall the app, and re-invite the bot to the channel |
| Penpot `test` fails | `docker compose -p penpot -f .claude/penpot/docker-compose.yaml ps`. The backend takes a minute to boot |

Each integration's README has a longer troubleshooting section.
