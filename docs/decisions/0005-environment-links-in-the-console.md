# 0005 — Links to each environment from the promotion path

| | |
|---|---|
| Status | **Accepted: options A and B** (2026-10-14, by the repo owner), B as refined under "Decision"; test plan passed 2026-10-14 (see Outcome) |
| Date | 2026-10-14 |
| Affects | `console/` (Promotion path panel and API); `.claude/cicd/cicd.ps1` (new commands `open`, `close`, `gateway`, `expose`; `deploy` and `promote` add the environment's Ingress); the cluster (minikube's ingress add-on) |
| Builds on | the four-environment promotion model (`CLAUDE.md`, "CI/CD & Minikube Deployment") |

## Context

The owner's requirement (2026-10-14): the console's **Promotion path** should link to the running
app in DEV, QA, UAT and PROD.

Today the panel shows which environments the build has reached, from the promotion record in
`state.json`. It has nothing to link to, because no environment has a stable address:

- Each environment is a namespace (`{project}-dev`, `-qa`, `-uat`, `-prod`) with a `NodePort`
  service. Kubernetes picks the node port at random (`pulse`: dev 30315, qa 32435, uat 32356).
- On the docker driver under Windows, node ports are not reachable from the host at all. The app
  is reached only through `kubectl port-forward` or `minikube service --url`, and both need a
  process that stays running. `cicd.ps1 url` prints those two commands for a human to run.
- `CLAUDE.md` routes every `kubectl` and `minikube` call through `cicd.ps1`, so the console cannot
  start a tunnel itself.
- Precedent: `unleash.ps1` starts its own hidden `kubectl port-forward` when its port is not
  listening, then checks it answers.
- Known hazard (`pulse` `infra_notes`): orphaned port-forwards once held port 8081 without
  forwarding and made e2e results swing from 42 passing to 0. A tunnel that is reused must be
  checked, not trusted.

## Options

### A. On-demand tunnels opened through `cicd.ps1` (recommended)

Two new `cicd.ps1` commands:

- `open <project> <env>`: if the environment's tunnel is recorded and `/health` answers through it,
  print its URL. Otherwise start a hidden `kubectl port-forward svc/<project> -n <project>-<env>`
  bound to `127.0.0.1` on a free local port, wait until `/health` answers (15 s), record
  `{port, pid, startedAt}` in `output/<project>/.factory/access.json`, and print
  `URL http://127.0.0.1:<port>`. Fails with a clear message if the namespace or service does not
  exist.
- `close <project> [env]`: stop the recorded tunnels (only the recorded process ids, and only if
  they are still `kubectl` processes) and clear their entries.

The console:

- Shows an **Open** link under each environment the promotion record says the build reached. It
  calls `POST /api/projects/:name/environments/:env/open`, which runs `cicd.ps1 open` and opens the
  returned URL in a new tab. While it starts, the link reads "Starting…"; a failure is shown under
  that environment.
- Shows **Not deployed** with no link for environments not yet reached.
- Lists open tunnels with a **Close** action, and runs `close` for everything when the console
  stops.

Ports are picked fresh per tunnel, not fixed, so two projects never collide and none clash with
the QA run's 8081. Recording the pid lets `close` stop only what it started.

Cost: one `kubectl` process per open environment, up to four per project; each binds loopback only.
`/health` answers without auth in every factory app (the cicd smoke test requires it).

### B. Fixed addresses through an ingress

Enable minikube's ingress addon, give each environment a host name (`dev.pulse.localhost` and so
on), and keep `minikube tunnel` running as a standing process.

Stable, bookmarkable links. But it changes every project's deploy artifacts (an Ingress per
environment, written by the cicd-deployer), `minikube tunnel` on Windows needs an elevated shell
that stays open, and it adds a long-running cluster-wide process to a node already at its 6 GiB
budget. Too heavy for the need.

### C. Link to the Confluence "Environments and Access" page

Each environment links to that project's Confluence page, which says how to reach it. No new
processes. But it does not open the app, which is what was asked.

## Recommendation

Option A, as the lighter of the three. The owner chose **both A and B** (below).

## Decision

**A and B together.** B gives every environment a fixed, bookmarkable address; A stays as the
direct way in, for when the shared gateway is down or an environment has no Ingress yet.

### B, refined: one shared gateway instead of `minikube tunnel`

Checking B before building it showed its two heaviest costs can be avoided:

- **No `minikube tunnel`, no elevated shell, no port 80.** Instead, one `kubectl port-forward`
  from `127.0.0.1:8088` to the ingress controller serves every project and environment. Port 8088
  is free here (and 80 is unused); `CICD_GATEWAY_PORT` overrides it.
- **No change to any project's deploy artifacts.** `cicd.ps1` generates each environment's
  Ingress itself, so the cicd-deployer agent and existing projects are untouched.
- **Host names need no setup.** Chrome, Edge and Firefox send `*.localhost` to the local machine,
  so addresses are `http://<env>.<project>.localhost:8088` (for example
  `http://uat.pulse.localhost:8088`) with no hosts-file edits. Browsers also treat `*.localhost` as
  a secure context, so apps that set `Secure` cookies still sign in over plain http.

New `cicd.ps1` commands for B:

- `gateway [start|status|stop]`: `start` enables minikube's ingress add-on if missing, gives its
  controller a **memory and CPU limit** (requests 100m / 90Mi, limits 250m / 256Mi: the node's
  memory limits are already overcommitted at 6.9 GiB on a 6 GiB budget, and `CLAUDE.md` requires
  limits, not just requests), then starts or checks the shared port-forward and records its pid in
  `output/.gateway.json`. It refuses to start if something else holds the port. `status` prints
  `UP <port>` or `DOWN`; `stop` ends only the recorded process.
- `expose <project> [env]`: applies an Ingress (`<env>.<project>.localhost` → the app's service)
  in every existing environment namespace of the project, or one. Prints each address.
- `deploy` and `promote` call `expose` for their environment after a successful rollout, on both
  engines, when the ingress controller is installed. A failure here only warns: a deploy never
  fails because of a link.

Cluster cost: one controller pod, capped at 256 MiB, and one host `kubectl` process in all.

### The console

Each environment in the Promotion path shows:

- reached, and its fixed address answers `/health` through the gateway: **Open** links straight to
  it (bookmarkable);
- reached, but no gateway or no Ingress yet: **Open** starts a direct tunnel (option A) and opens
  that; a panel action **Set up fixed links** runs `gateway start` and `expose` for the project;
- not reached: **Not deployed**, no link.

Direct tunnels the console opened are listed with **Close**, and are closed when the console stops.
The gateway is shared by every project, so it keeps running; `cicd.ps1 gateway stop` ends it.

## Test plan

On `pulse` (read-only for the app: opening a tunnel changes nothing in the environment).

| # | Test | Pass |
|---|---|---|
| **A** | | |
| 1 | Open DEV, QA, UAT directly (`cicd.ps1 open`) | each opens the app; `/health` answers on its port |
| 2 | PROD (not reached) | the console shows "Not deployed", no link |
| 3 | Open DEV directly again | reuses the recorded tunnel, no new `kubectl` process |
| 4 | Kill the DEV tunnel by hand, then open DEV | detected as dead; a new tunnel starts and works |
| 5 | `cicd.ps1 open pulse prod` (no namespace) | clear failure, nothing recorded |
| 6 | Binding | every tunnel listens on `127.0.0.1` only |
| 7 | `close` and console stop | recorded tunnels stopped; no orphan left; an unrelated `kubectl` process is never touched |
| 8 | QA run unaffected | no tunnel uses 8081 |
| **B** | | |
| 9 | `gateway start` twice | add-on enabled and controller limited (250m / 256Mi) the first time; the second run changes nothing |
| 10 | `expose pulse` | `dev`, `qa`, `uat`.pulse.localhost:8088 each answer `/health` from their own environment; an unknown host gets the controller's 404, never another app |
| 11 | Sign-in through a fixed address | the app's sign-in works in the browser at `http://dev.pulse.localhost:8088` |
| 12 | Gateway dies | console falls back to direct tunnels; `gateway start` restores the same addresses |
| 13 | A deploy adds its Ingress | promoting `pulse` to uat again (same image) re-applies its Ingress; the address still answers |
| 14 | Cluster health | all `pulse` environment pods still running; node not under memory pressure |
| 15 | `gateway start` with port 8088 taken by another program | refused with a message, nothing started |

Results go into "Outcome". If a test fails, the record says so and that part is not merged.

## Consequences

- One click from the console to the running app in any reached environment, at a fixed address
  once the gateway is up.
- The console starts background processes. They are bounded (one per open environment), loopback
  only, recorded, and stopped by `close` or when the console stops.
- Fixed addresses depend on the gateway port-forward: if it dies (for example when the controller
  pod restarts), the addresses stop answering until `gateway start` runs again. Direct tunnel
  addresses (A) are not bookmarkable: their port changes when they restart.
- The cluster gains one platform component, the ingress controller, inside a stated limit.

## Rollout

Console changes and the `cicd.ps1` commands on their own branch and pull request with this record
linked; the `cicd.ps1` part as a patch in the same pull request, applied with the owner's
go-ahead, as with earlier `.claude/` changes.

## Outcome

Tested 2026-10-14 on `pulse` (dev, qa and uat deployed, all on image `cb886da`; prod not
deployed). The `cicd.ps1` change is `docs/patches/environment-links-cicd.patch`, applied for the
tests.

| # | Result | Evidence |
|---|---|---|
| 1 | Pass | `open` started tunnels to dev, qa, uat; each answered `/health`; their command lines name `pulse-dev`, `pulse-qa`, `pulse-uat`. From the console, DEV's Open (gateway off) started a tunnel and loaded the app's login page |
| 2 | Pass | PROD shows "Not deployed", no link |
| 3 | Pass | Second `open pulse dev` printed REUSED; `kubectl` process count unchanged (3) |
| 4 | Pass | DEV tunnel killed by hand; `open` started a new one on a new port, `/health` answered |
| 5 | Pass | `open pulse prod`: "pulse is not deployed to prod (no service pulse in namespace pulse-prod)"; nothing recorded |
| 6 | Pass | All tunnels and the gateway listen on `127.0.0.1` only |
| 7 | Pass | `close` stopped the three recorded tunnels and left an unrelated `kubectl port-forward` running; a second `close` was harmless. Stopping the console (Ctrl+C) closed its open DEV tunnel and removed `access.json` |
| 8 | Pass | Tunnel ports are drawn from 20000-40000; none used 8081 |
| 9 | Pass | First `gateway start` enabled the ingress add-on (controller v1.14.3) and set requests 100m / 90Mi, limits 250m / 256Mi; the second printed "already running" and changed nothing |
| 10 | Pass | `expose pulse` added dev, qa, uat (prod skipped). Each address answered `/health`; the controller's log shows each served by its own environment's pod (10.244.0.245 / .242 / .246, matching each namespace's endpoints). Unknown hosts and `prod.pulse.localhost` got the controller's 404 |
| 11 | Pass | Signed in as the QA fixture admin at `http://qa.pulse.localhost:8088` in a Chromium browser; landed on Team Polls as "Qa Admin" |
| 12 | Pass | Gateway killed by hand: `gateway status` DOWN, the console switched every Open to a direct tunnel and offered "Set up fixed links"; that button brought the gateway back and the same three addresses answered |
| 13 | Pass | With uat's Ingress deleted, `promote pulse uat` (same image, Tekton, 28 s) printed "Address: http://uat.pulse.localhost:8088"; the Ingress was back and answering |
| 14 | Pass | All six `pulse` pods running; no memory, disk or PID pressure; node using 2.46 of 6 GiB. Two old failed pods (a build OOM-killed 14 h earlier, a deploy errored 5 h earlier) predate this change |
| 15 | Pass | With another program on 8088, `gateway start` refused ("Port 8088 is held by another program..."); no `kubectl` started, nothing recorded |

Found and fixed while testing:

- `open` first failed with "The cluster is not running" while it was running: a `minikube status`
  call failed once, just after the machine resumed. `open` no longer makes that separate check;
  its `kubectl` read reports an unreachable cluster itself.
- A new Ingress took a few seconds to load, so its address briefly answered 404. `expose` now
  waits up to 15 s for the address to answer when the gateway is up.

Also confirmed: the gateway started from the console runs under the WMI host, not the console, so
it keeps running when the console stops.

Not covered: `pulse`'s state file records promotions to dev and qa only (the uat promotion made on
2026-10-14 was never written to it), so the console shows UAT as "Not deployed" although it runs
and answers at `http://uat.pulse.localhost:8088`. The console follows the promotion record by
design; the record needs updating. In the in-app browser pane, Open on a direct tunnel loaded in
the same tab; an ordinary browser opens a new one.
