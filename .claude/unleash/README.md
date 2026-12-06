# Unleash Integration (feature flags with targeted release)

The factory's feature flags are backed by [Unleash](https://github.com/Unleash/unleash)
(Apache-2.0 OSS) — one shared server for all projects, running in the local
minikube cluster (namespace `factory-flags`), giving every `ff_*` flag from the
product plan real release control: on/off kill switches, **gradual percentage
rollouts** (sticky per user), and targeting via strategies in the Unleash UI.

## Architecture

- **Server:** installed once per cluster by `..\cicd\cicd.ps1 flags`
  (idempotent — Postgres + Unleash v6, NodePort 30242). UI login
  `admin / unleash4all`; tokens are bootstrapped by the manifest. Local-only:
  nothing here is a real secret.
- **Flag naming:** Unleash OSS has a single project, so factory projects are
  grouped by name prefix — plan flag `ff_page_composer` in project
  `editorial-cms` is the Unleash feature **`editorial-cms.ff_page_composer`**.
- **Client (this folder):** `unleash.ps1` wraps the Admin API — the
  orchestrator creates each project's flags from the approved product plan at
  Phase 4 start. Nothing else calls the Unleash API directly.
- **Generated apps:** the spec-writer specs the official `unleash-client`
  Node SDK reading `UNLEASH_URL` + `UNLEASH_API_TOKEN` env vars, with a
  hard rule: **when the env vars are unset, every flag falls back to the
  product plan's Release 1 default** — apps always run without the server
  (dev, CI, tests). Frontends get flag states from the backend (bootstrap/
  settings endpoint), not from Unleash directly.
- **Deploys:** `deploy/k8s/` manifests set
  `UNLEASH_URL=http://unleash.factory-flags.svc.cluster.local:4242/api` and the
  bootstrap client token so deployed apps evaluate real flags.

## Setup

```powershell
..\cicd\cicd.ps1 flags        # installs/updates the server, prints URL + tokens
notepad config.local.ps1      # paste the two lines the command printed
.\unleash.ps1 test            # expect: OK - Unleash healthy ...
```

## Command reference

| Command | Purpose |
|---|---|
| `test` | Server health + admin token check |
| `ensure-flag <project> <ff_name> [desc] [on\|off]` | Create flag if missing (idempotent) |
| `enable <project> <ff_name> [env] [rollout%]` | Gradual-rollout strategy + on (default: development, 100%) |
| `disable <project> <ff_name> [env]` | Kill switch |
| `list <project>` | The project's flags and per-env state |
| `snapshot <project>` | Logfmt state lines (flag, env, on/off, rollout %) + total/on/off summary — relayed to Grafana Loki by the orchestrator |
| `url` | Print the UI URL |

Flag telemetry lands in the project's own Grafana dashboard ("Pipeline - {project}",
Feature Flags row) — and it is **live**: a json-exporter deployment (installed
alongside the server by `cicd.ps1 flags`) converts the Unleash client API into
`unleash_flag_enabled{flag}` gauges that Alloy scrapes every 30s, driving the
total/ON/OFF tiles and a per-flag on/off state timeline. Toggles made in the
Unleash UI show up within ~30s. Pipeline runs also push point-in-time
`flag_state` snapshots to Loki carrying rollout % and launch targeting.

Targeted releases beyond percentages (segments, user IDs, constraints) are
managed in the Unleash UI — the factory creates the flags and sets Release 1
defaults; humans refine targeting there.

## Per-project opt-in
Feature flagging is a PER-PROJECT choice, asked when the product is defined
(Phase 1.7): **yes** / **no** / **recommend** (the product-manager decides and
justifies). Flag-less projects get zero flag plumbing. For flagged projects the
server is verified only at Phase 4 start — reply `skip flags` there (or leave
Unleash unconfigured) and the app hardcodes the plan's Release 1 defaults
instead. A missing flag server never blocks the pipeline.
