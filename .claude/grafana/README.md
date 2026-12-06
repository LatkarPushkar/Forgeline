# Factory ↔ Grafana Integration (Grafana Cloud)

The factory is observable end-to-end in **Grafana Cloud** (free tier), on two levels:

1. **The factory itself** — the orchestrator pushes a pipeline event to Loki at
   every phase, approval, scan, fix attempt, and publish. The bundled
   **Software Factory - Pipeline** dashboard shows runs, events per project,
   security verdicts, and the raw event stream.
2. **Every generated project** — the observability-builder agent (Step 4c.5)
   instruments each app with `/health`, Prometheus `/metrics`
   (`http_requests_total`, `http_request_duration_seconds`), JSON request
   logging, and a `monitoring/` folder with Grafana Alloy config for shipping
   metrics to your stack. The factory provisions a per-project
   **App - {project}** dashboard automatically.

All Grafana calls go through one script: **`.claude/grafana/grafana.ps1`**
(Loki push API + Grafana HTTP API). Nothing else talks to Grafana directly.

---

## One-time setup

### 0. Create the account + stack
<https://grafana.com> → sign up (free tier) → a stack is created for you
(e.g. `yourstack.grafana.net`). Everything below happens in two places:
the **Grafana Cloud portal** (grafana.com account page) and **your Grafana
instance** (yourstack.grafana.net).

### 1. Service account token (dashboards + annotations)
In **your Grafana instance**: Administration → Users and access →
**Service accounts** → Add service account (name `factory`, role **Editor**)
→ Add service account token. Copy the `glsa_...` token.

### 2. Loki push credentials (pipeline events)
In the **Grafana Cloud portal**: your stack → **Loki** → *Details* (or
"Send Logs"). Note:
- the push URL host, e.g. `https://logs-prod-028.grafana.net`
- the numeric **User** id
Then create a token for it: portal → **Security → Access Policies** →
Create access policy (realm: your stack, scope **logs:write**) → Add token.
Copy the `glc_...` token.

### 3. Add credentials
```powershell
cd C:\Users\PushKar\Desktop\factory\.claude\grafana
Copy-Item config.local.ps1.example config.local.ps1
notepad config.local.ps1
```

| Variable | Example | From |
|---|---|---|
| `GRAFANA_URL` | `https://yourstack.grafana.net` | your stack URL |
| `GRAFANA_TOKEN` | `glsa_...` | step 1 |
| `GRAFANA_LOKI_URL` | `https://logs-prod-028.grafana.net` | step 2 (host only, no path) |
| `GRAFANA_LOKI_USER` | `123456` | step 2 (numeric User) |
| `GRAFANA_LOKI_TOKEN` | `glc_...` | step 2 (logs:write token) |

`config.local.ps1` is gitignored — it is never committed.

### 4. Verify + provision the factory dashboard
```powershell
.\grafana.ps1 test               # checks the Grafana API AND a real Loki push
.\grafana.ps1 setup-dashboards   # creates the 'Software Factory - Pipeline' dashboard
```

---

## Command reference

| Command | What it does |
|---|---|
| `grafana.ps1 test` | Verify Grafana API + Loki push access |
| `grafana.ps1 event <project> <event> [k=v ...]` | Push a pipeline event to Loki (labels: `job=factory`, `project`, `event`) |
| `grafana.ps1 annotate "<text>" [tags]` | Create a Grafana annotation (tagged `factory`) |
| `grafana.ps1 dashboard <file.json>` | Create/update any dashboard from JSON |
| `grafana.ps1 app-dashboard <project>` | Provision the per-project app dashboard from `dashboards/app-overview.json` |
| `grafana.ps1 setup-dashboards` | Provision `dashboards/factory-pipeline.json` |

Event names the pipeline uses: `run_start`, `approval` (with `checkpoint=1|2|3`),
`phase_complete` (with `phase=4a..4h`), `tests` (with `passed=`/`failed=`),
`security_scan` (with `verdict=PASS|FAIL critical= high=`), `fix_attempt`
(with `attempt=`), `published` (with `repo=`), `run_complete`.

---

## How it plugs into `/factory`

| Pipeline point | Grafana action |
|---|---|
| **Pre-flight** (session start) | `test`, or the user replies `skip grafana` |
| Run start + each approval | `event` push |
| Each Phase 4 step completes | `event` push (tests/security include result fields) |
| **Step 4c.5** | observability-builder instruments the generated app |
| Fix loop attempts | `event fix_attempt attempt=n` |
| **Phase 5** | `app-dashboard {project}` provisioned + `run_complete` event + annotation |

### Dashboards & datasource UIDs
The bundled dashboards reference Grafana Cloud's built-in datasources by their
stable UIDs: `grafanacloud-logs` (Loki) and `grafanacloud-prom` (Prometheus).
On a Grafana Cloud stack these exist out of the box. On self-hosted Grafana
you'd edit those UIDs in `dashboards/*.json`.

### Metrics shipping from the CI/CD stage (optional, 3 more values)

Step 4g.5 deploys each project to local minikube; an in-cluster Grafana
Alloy collector (installed by `.claude/cicd/cicd.ps1 monitor`) scrapes the
deployed pods and remote_writes to Grafana Cloud Prometheus — this is what
puts live data on the "App - {project}" dashboards. It needs three more
values in `config.local.ps1`, documented in the example file:
`GRAFANA_PROM_URL` (Prometheus Details page → remote_write endpoint),
`GRAFANA_PROM_USER` (numeric instance ID), `GRAFANA_PUSH_TOKEN`
(access-policy token with **metrics:write**). Missing values are not an
error — `cicd.ps1 monitor` prints SKIPPED and deploys proceed without
metric shipping. Setup details: `.claude/cicd/README.md`.

### App metrics flow (generated projects)
The app exposes `/metrics`; metrics reach Grafana Cloud only when the developer
runs **Grafana Alloy** with the shipped `monitoring/alloy-config.river` and the
env vars from `monitoring/.env.example` (Prometheus **remote_write** endpoint,
user id, and a `metrics:write` access-policy token — same portal pages as
step 2, but for Prometheus). Nothing ships automatically and no credentials
are embedded in generated projects. Until Alloy runs, the app dashboard shows
"no data" — that is expected, not broken.
