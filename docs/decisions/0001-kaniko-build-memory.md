# 0001 — Kaniko build memory

| | |
|---|---|
| Status | **Accepted: option A** (2026-10-14, by the repo owner). The test plan's memory check missed by 17 MiB; the owner chose to merge A anyway and grow the cluster as the real fix (see "Decision after testing") |
| Date | 2026-10-14 |
| Affects | `.claude/cicd/tekton/10-tasks.yaml` (the `factory-build` Task), possibly cluster sizing |
| Supersedes | nothing |

## Context

### What failed

The first real project build through the Tekton engine failed on 2026-10-14:

- Project `pulse`, commit `cb886da` (a Next.js app), `cicd.ps1 build pulse`.
- TaskRun `build-pulse-p7j5m` ran for 2m13s. `npm ci` completed, kaniko logged
  `Taking snapshot of full filesystem...`, and the step was killed:
  `"step-build-and-push" exited with code 255: OOMKilled`.
- The build step's limit is **1500Mi** (request 512Mi). The Kubernetes API server stayed
  healthy throughout.

The only earlier Tekton build was a throwaway one-file Node app (35 seconds). It proved the
wiring, not the memory envelope.

### Why the limit cannot simply go up

Measured on 2026-10-14, not taken from the documents:

| Fact | Value |
|---|---|
| minikube container memory / CPU | **4 GiB / 2 CPU** (`docker inspect minikube`) |
| In use now, with `pulse` dev + qa running | 2.27 GiB (57%) |
| Free | ~1.7 GiB |
| `pulse` uat + prod not yet deployed | will add ~2 × (128Mi + 64Mi) requests, 2 × (256Mi + 96Mi) limits |

`CLAUDE.md` and `.claude/cicd/README.md` both describe the cluster as **6 GB**. The running
cluster is 4 GiB: `cicd.ps1` defaults `CICD_MEMORY` to 4096 and that is what it was started
with. Every budget figure in the documents assumes memory this node does not have.

The cluster budget rules (`.claude/agents/cicd-deployer.md`, "Cluster Resource Budget") set
about 1.5 GB of headroom for one in-cluster build and say builds must be capped well under the
node. They record why: a kaniko build with a 3Gi limit once used 3.97 of 4 GB, starved the API
server and forced a cluster restart. On today's 4 GiB node, a larger build limit repeats that
risk.

### What kaniko is doing at the point of failure

The Task runs kaniko `v1.23.2` with `--cache=true` and no snapshot tuning. After a `RUN` step,
kaniko snapshots the filesystem to build the layer, and with caching on it also keeps a
compressed copy of the layer to push to the cache. For a `node_modules` tree that is the
largest layer in the image, and it is where the memory peaks.

## Options

### A. Keep the 1500Mi limit and make kaniko use less memory — recommended

Add two kaniko flags to the `factory-build` Task:

- `--compressed-caching=false` — kaniko's own documented setting for large builds: cached
  layers are not tar-compressed in memory. Lower memory, at the cost of a longer build and
  larger cache entries.
- `--snapshot-mode=redo` — decides what changed from file metadata (mtime, size, mode)
  instead of hashing every file's contents. Lower memory and CPU. It can miss a change that
  keeps size and mtime identical, which does not happen in a fresh build container.

Not proposed now: `--single-snapshot` (one snapshot at the end). It saves the most memory but
removes per-step layers and with them most of the caching benefit.

- **For:** stays inside the documented build budget; no cluster change; no change for projects
  that already build.
- **Against:** slower builds and a less efficient cache (to be measured); not yet proven to fit.

### B. Raise the build limit, for example to 2500Mi

- **For:** one-line change, very likely enough for `pulse`.
- **Against:** on a 4 GiB node with 2.27 GiB in use it leaves no headroom, and grows worse as
  uat and prod are deployed. This is the failure the budget rules were written after.

### C. Grow the cluster to the documented 6 GiB, then decide between A and B

- **For:** makes the cluster match what `CLAUDE.md` and the README already say.
- **Against:** needs a minikube restart with `--memory 6144`, which takes every environment
  down while it happens. The WSL2 VM has about 7.6 GiB, so 6 GiB for minikube leaves little for
  Windows-side work.

### D. Build Next.js projects on the docker engine

`CICD_ENGINE=docker` for these projects: the host Docker daemon builds, using no cluster memory.

- **For:** works today, with the build path `pulse` has always used.
- **Against:** gives up in-cluster builds, which is the reason Tekton was wired in (portability
  to a managed cluster).

## Recommendation

1. **Option A**, tested on `pulse` before it is merged.
2. If `pulse` still runs out of memory under A, stop and come back to this record to choose
   between **C** and **D**. Do not raise the build limit on a 4 GiB node.
3. Separately of this decision: today's dev → qa → QA chain can run now on **D** for one run
   (`CICD_ENGINE=docker`), if the owner wants it before A is proven.

## Test plan for option A

Run from a scratch copy of `.claude/cicd/` (the pre-tool-use hook blocks agent edits under
`.claude/`), building the real `pulse` project at `cb886da`.

| Measure | How | Pass |
|---|---|---|
| Build result | TaskRun condition | `Succeeded` |
| Peak node memory | `docker stats minikube` sampled every 5 s | below 3.6 GiB (90% of 4 GiB) |
| API server | `kubectl get --raw /readyz` every 15 s | `ok` throughout |
| Image present | registry `v2/pulse/tags/list` | contains `cb886da` |
| Image works | Tekton deploy to `pulse-dev` + in-cluster smoke | rollout complete, `/health` and `/metrics` pass |
| Build time | TaskRun duration | recorded, compared with the failed 2m13s attempt |

The measured numbers are written back into this record under "Outcome". If any check fails, the
record is updated with what was seen and the change is not merged.

## Consequences

- If A works: every Tekton build runs with the two flags. Builds get slower and the cache less
  efficient by an amount this record will state; nothing else changes.
- Regardless of the outcome, two findings from writing this record need their own follow-up:
  - **Documented cluster size is wrong.** `CLAUDE.md` and `.claude/cicd/README.md` say 6 GB; the
    cluster is 4 GiB. Either the documents or the cluster should change (option C is one way).
  - **One platform pod's limit exceeds the node.** `tekton-pipelines-remote-resolvers` carries
    Tekton's default 4Gi memory limit on a 4 GiB node, against the budget rule that limits must
    protect the node.

## Rollout

The change to `.claude/cicd/tekton/10-tasks.yaml` is delivered as a patch under
`docs/patches/`, applied by the owner (or with explicit approval), on its own branch and pull
request with this record linked from the description.

## Outcome

Test run 2026-10-14, from a scratch copy of `.claude/cicd/` with the two flags added and the
1500Mi limit unchanged, building `pulse` at `cb886da`.

| Measure | Result | Pass? |
|---|---|---|
| Build result | TaskRun `build-pulse-xtd5c` **Succeeded** (03:23:19 → 03:29:46 UTC) | yes |
| Peak node memory | **3.617 GiB** at 08:54:56 local, one sample; the next highest were 3.50, 3.49, 3.45 GiB. Baseline before the build: 2.27 GiB | **no**, by 17 MiB over the 3.6 GiB mark |
| API server | 21 of 21 checks `ok` | yes |
| Image present | registry tags for `pulse`: `["cb886da"]` | yes |
| Image works | deployed to `pulse-dev` through Tekton: rollout complete, in-cluster smoke passed (86 s). Then, at the owner's request, promoted unchanged to `pulse-qa`: rollout complete, smoke passed (40 s) | yes |
| Build time | **6 min 27 s**, against 2 min 13 s for the attempt that was killed | recorded |

**Verdict: option A does not pass its own test plan.** It fixes the out-of-memory kill and the
image is good, but the node peaked at 90.4% of its memory against a pass mark of 90%. Under this
record's rule, the change is **not merged** yet.

What the numbers say: a single in-cluster build takes the node from 2.27 GiB to about 3.5–3.6
GiB, and that is with only two of the four `pulse` environments running and no other project
deployed. Adding uat and prod, or a second project, would leave a build no room at all, with or
without these flags.

Decision needed from the owner, choosing one:

1. **Accept A with the measured margin** and merge the flags, treating 3.617 GiB as close enough
   for now, and take up option C (grow the cluster to 6 GiB) as the real fix before more
   environments are deployed.
2. **Go to option C now**: restart minikube at 6 GiB, re-run this test plan, then merge A.
3. **Go to option D** for Next.js projects (docker engine) and keep Tekton for smaller images.

Side effects of the test, for the record:

- The cluster's `factory-build` Task now carries the two flags, because `cicd.ps1` applies its
  Task definitions on every run. The next run of the repository's `cicd.ps1` puts the old
  definition back.
- `pulse-dev` and `pulse-qa` now run `cb886da`, built by Tekton. They ran `9052792` before.

## Decision after testing

2026-10-14, by the repo owner: **choice 1.** Merge option A with the measured margin.

- The two kaniko flags go into `.claude/cicd/tekton/10-tasks.yaml` as tested; the 1500Mi limit
  is unchanged.
- Peak node memory of 3.617 GiB against a 3.6 GiB mark is accepted for now, as the cost of
  building in the cluster on a 4 GiB node.
- **Follow-up, required before more environments are deployed:** grow the cluster to the
  documented 6 GiB (option C), then re-run this test plan. Until then, deploying `pulse` uat or
  prod, or a second project, would leave an in-cluster build no headroom. That follow-up gets its
  own decision record, because it restarts the cluster and changes `cicd.ps1`'s default size.
