# Factory CI/CD - Minikube Deploys + Grafana Monitoring

Step 4g.5 of the pipeline containerizes each validated project, deploys it
to a **local minikube cluster**, smoke-tests `/health` and `/metrics`, and
ships the app's metrics to **Grafana Cloud** via an in-cluster Grafana
Alloy collector - so the per-project **"App - {project}"** dashboard shows
live data. It also generates a `bitbucket-pipelines.yml` in every project,
so pushes to the published Bitbucket repo run tests + a docker build as CI.

All deploy operations go through one script: **`.claude/cicd/cicd.ps1`**.
Nothing else calls `docker`, `kubectl`, or `minikube` directly.

---

## One-time machine setup (Windows 11 Home)

Windows Home has no Hyper-V, so minikube runs on the **docker driver**,
which needs Docker Desktop, which needs WSL2. One elevated pass + one reboot:

1. **WSL2** (elevated PowerShell): `wsl --install --no-distribution`
   (Docker Desktop only needs the WSL2 kernel, not a Linux distro.)
2. **Docker Desktop**: `winget install -e --id Docker.DockerDesktop`
3. **minikube**: `winget install -e --id Kubernetes.minikube`
4. **kubectl**: `winget install -e --id Kubernetes.kubectl`
5. **Reboot** (required by WSL2).
6. Launch **Docker Desktop** once - accept the license, keep
   "Use the WSL 2 based engine" checked. Wait until `docker info` succeeds.
7. First cluster start (downloads ~1 GB, takes minutes):
   `minikube start --driver=docker --memory=6144 --cpus=2`

   **6GB, not 4.** Everything runs inside this cluster - four app environments, the
   platform services (Tekton, Unleash, Alloy, registry) AND the builds themselves.
   4GB fits the running apps but leaves no headroom to BUILD in-cluster: a kaniko
   build given a 3Gi limit consumed 3.97 of 4GB, starved kube-apiserver until it
   stopped answering, and the cluster had to be restarted. On a 16GB host this
   leaves ~9-10GB for the OS and your own work. See the Cluster Resource Budget in
   `.claude/agents/cicd-deployer.md` for how the 6GB is divided and the limits that
   keep it honest.
8. Verify: `powershell -ExecutionPolicy Bypass -File .claude/cicd/cicd.ps1 test`
   should end with `OK - CI/CD ready (target: minikube/docker driver)`.

Fresh winget installs may not be on an already-open shell's PATH -
`cicd.ps1` probes the WinGet Links dirs, `C:\Program Files\Kubernetes\Minikube`,
and Docker Desktop's `resources\bin` automatically.

## Grafana Cloud metrics credentials (optional but recommended)

Without these, deploys still work - only metric shipping is SKIPPED.
In the **Grafana Cloud portal** (grafana.com, not your Grafana instance):

1. Your stack -> **Prometheus** -> *Details*: copy the **remote write
   endpoint** URL (e.g. `https://prometheus-prod-XX.grafana.net/api/prom/push`)
   and the numeric **Username / Instance ID**.
2. **Security -> Access Policies** -> create a policy (realm: your stack,
   scope **metrics:write**) -> **Add token** -> copy the `glc_...` token.
3. Add all three to `.claude/grafana/config.local.ps1` (gitignored):

```powershell
$env:GRAFANA_PROM_URL   = "https://prometheus-prod-XX.grafana.net/api/prom/push"
$env:GRAFANA_PROM_USER  = "1234567"
$env:GRAFANA_PUSH_TOKEN = "glc_..."
```

These are the SAME variable names generated projects use in their
`monitoring/.env.example` - one set of values serves both.

---

## Command reference

| Command | What it does |
|---|---|
| `cicd.ps1 test` | Verify docker + daemon + minikube + kubectl + cluster + creds; sentinel `OK - CI/CD ready` |
| `cicd.ps1 start` | Start the minikube cluster (idempotent, lazy - deploys call it automatically) |
| `cicd.ps1 build <project> [tag]` | Build the image once from `output/{p}/deploy/Dockerfile` - in-cluster with kaniko (tekton engine) or `docker build` + `minikube image load` (docker engine); tag defaults to the project's short git SHA |
| `cicd.ps1 deploy <project> [env] [tag]` | Apply `deploy/k8s/*.yaml` into the env's namespace + wait for rollout; the tekton engine also smokes it in-cluster |
| `cicd.ps1 promote <project> <qa\|uat\|prod> [tag]` | Deploy the tag already running in the previous env - never a rebuild |
| `cicd.ps1 smoke <project>` | Transient port-forward; assert `/health` 200 and `/metrics` contains `http_requests_total` |
| `cicd.ps1 status <project>` | Deployment/pod/service summary |
| `cicd.ps1 url <project>` | Print the persistent-access command (needs a live tunnel window on the docker driver) |
| `cicd.ps1 undeploy <project>` | Delete the project's namespace |
| `cicd.ps1 monitor` | Install/update the in-cluster Grafana Alloy collector (SKIPPED if no metrics creds) |

## Engines: Tekton or docker

`build`, `deploy` and `promote` run on one of two engines, chosen by `CICD_ENGINE`
(`auto` by default; set it in `config.local.ps1` or the environment):

| Engine | Build | Deploy / promote |
|---|---|---|
| `tekton` | A `factory-build` TaskRun: kaniko builds in the cluster and pushes to the minikube registry as `localhost:5000/<project>:<tag>` | A `factory-promote` PipelineRun: apply manifests, wait for rollout, smoke `/health` and `/metrics` from inside the cluster |
| `docker` | `docker build` on this machine + `minikube image load` | Manifests applied from this machine with `kubectl` |

- **`auto`** uses tekton when the cluster has Tekton Pipelines and the `registry`
  addon (and Git Bash is installed, to copy sources in), otherwise docker.
  `cicd.ps1 test` prints which one it will use.
- **Fallback is for an unavailable Tekton only.** A run that starts and fails is a
  real failure: the task status and logs are printed and the command exits 1. To
  force the host path for one call: `$env:CICD_ENGINE = "docker"`.
- **The engines interoperate per tag.** Manifests keep naming the image as the bare
  `<project>:__TAG__`. At deploy time the tag is looked up in the cluster registry:
  if tekton built it, the image reference is pointed at the registry; otherwise the
  node-loaded image is used. A project can switch engine between waves.
- **Definitions are applied on every run** from `tekton/*.yaml` (RBAC, Tasks,
  Pipelines), so editing them needs no separate install step.
- **Runs live in namespace `factory-cicd`**, labelled `factory.dev/project`. The
  newest 5 build runs and 5 deploy runs per project are kept, older ones deleted.
- `CICD_TEKTON_TIMEOUT` (seconds, default 1800) bounds a run; a run that exceeds it
  is deleted so a stuck build cannot keep holding memory.
- Legacy single-namespace manifests (no `__NS__`) always deploy on the docker engine.

One-time cluster prerequisites for the tekton engine: Tekton Pipelines installed
(`kubectl apply -f https://storage.googleapis.com/tekton-releases/pipeline/latest/release.yaml`)
and `minikube addons enable registry`.

## Architecture

```
minikube cluster
+----------------------------+   +---------------------------------+
| namespace: {project-a}     |   | namespace: factory-monitoring   |
|   Deployment {project-a}   |   |   Deployment alloy              |
|   (pod annotations:        |<--+   scrapes annotated pods,       |
|    prometheus.io/scrape,   |   |   remote_writes to Grafana      |
|    port, path, job)        |   |   Cloud Prometheus              |
|   Service (NodePort)       |   +---------------------------------+
+----------------------------+
```

**Annotation contract** (set by the cicd-deployer agent on every app pod;
the dashboards depend on it):

| Annotation | Value |
|---|---|
| `prometheus.io/scrape` | `"true"` |
| `prometheus.io/port` | the app port |
| `prometheus.io/path` | `"/metrics"` |
| `prometheus.io/job` | the project slug - MUST equal the `job` label the "App - {project}" dashboard queries |

**Secret handling:** `cicd.ps1 monitor` builds the `grafana-cloud-metrics`
Secret manifest in memory and pipes it to `kubectl apply -f -` via stdin.
Credentials never appear on a command line (the factory audit hook logs
all command inputs) and never touch the filesystem. The Alloy river config
is secret-free - it reads `env(...)` supplied by `envFrom: secretRef`.

## Troubleshooting

- **`NOT RUNNING - docker daemon`**: start Docker Desktop, wait for the
  whale icon to settle, re-run `cicd.ps1 test`.
- **Binaries "MISSING" right after install**: open a fresh terminal, or
  rely on cicd.ps1's fallback probing - do not hand-edit PATH.
- **App URL**: on the docker driver NodePorts are not directly reachable;
  `minikube service <p> -n <p> --url` opens a tunnel that lives only while
  that window stays open. `kubectl port-forward` is the alternative.
- **Rollout timeout**: `kubectl describe pods -n <project>` - usually a
  crash-looping container (check the app's start command in the
  Dockerfile) or a failing readiness probe (`/health` must return 200).
- **Reclaim RAM**: `minikube stop` when not deploying; `minikube delete`
  for a full reset (next deploy re-creates everything, including Alloy
  via `cicd.ps1 monitor`).
- **No data on the app dashboard**: `cicd.ps1 monitor` SKIPPED? Add the
  GRAFANA_PROM_* credentials. Alloy running? `kubectl get pods -n
  factory-monitoring`. Give it ~1 min after the first deploy (15s scrape
  + remote_write flush).
