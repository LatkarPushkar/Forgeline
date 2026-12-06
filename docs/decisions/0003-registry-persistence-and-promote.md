# 0003 — Keep registry images across restarts, and promote the exact image

| | |
|---|---|
| Status | **Accepted: 1A, falling back to 1B; and 2A** (2026-10-14, by the repo owner). Test plan run: **1A held, so 1B was not needed; 2A passed every test**; see "Outcome" |
| Date | 2026-10-14 |
| Affects | the cluster registry; `.claude/cicd/cicd.ps1` (`Get-ImageRepo`, `Invoke-Deploy`, `promote`); possibly a new manifest under `.claude/cicd/k8s/` |
| Follows | [0002 — Grow the cluster to 6 GiB](0002-cluster-memory-6gib.md), whose restart test caused the failure below |

## Context

### What happened

On 2026-10-14, `cicd.ps1 promote pulse uat` failed after its 5-minute rollout timeout. Two
separate flaws combined:

1. **The cluster registry lost every image when the cluster restarted.** Record 0002's step 6
   stopped and started the cluster. Afterwards the registry's catalog was empty
   (`{"repositories":[]}`). `pulse` dev and qa kept running only because the node still had
   `localhost:5000/pulse:cb886da` in its local image store. Record 0002 reported that nothing
   broke; it did not check the registry.
2. **`promote` derived the image instead of copying it, and failed slowly.** `cicd.ps1` decides
   which image to deploy by looking the tag up in the registry (`Get-ImageRepo`). The tag was
   missing, so it fell back to the bare `pulse:cb886da`, which means "an image the docker engine
   loaded onto the node". No such image existed. Kubernetes reported `ErrImagePull` within seconds,
   but the deploy step waited out its full 5-minute rollout timeout before failing.

Recovery that day: the node's cached copy was pushed back into the registry
(`docker push localhost:5000/pulse:cb886da` inside the node), and the promotion was re-run. The
registry now shows a different digest for the image (`sha256:0eec14…` against the original
`sha256:9de551…`), because Docker recompresses layers when it pushes. All three environments were
checked on the node and run the same local image, `sha256:03f23a32e18f`. The kaniko build cache was
also lost; the next build of any project will be a cold one.

### Measured on 2026-10-14

| Fact | Value |
|---|---|
| Registry | minikube's `registry` addon: `registry:3.0.0`, **no volumes**, so images live in the container's writable layer |
| How the node reaches it | the addon's `registry-proxy` DaemonSet publishes host port 5000, which is why the kubelet pulls from `localhost:5000` |
| Addon labels | `addonmanager.kubernetes.io/mode: Reconcile` — minikube re-applies its own addon manifests on every `minikube start` |
| Volumes that **did** survive the restart | every PersistentVolumeClaim on the `standard` class (`k8s.io/minikube-hostpath`): the three `pulse` databases, Unleash's database, the Tekton source workspace |

So persistent volumes already work on this cluster. The registry simply does not use one.

### Why it matters

Any cluster restart, Docker Desktop restart, `wsl --shutdown` or machine reboot empties the
registry. Every project's next uat or prod promotion would then fail the same way, and a pod in
dev or qa that has to be recreated on a node without the image cached could not start either.
The factory's rule that an artifact is **promoted, never rebuilt** depends on the registry still
holding it.

## Fix 1 — keep registry images across restarts

### 1A. Give the addon's registry a persistent volume — recommended, tried first

Patch the addon's `registry` Deployment to mount a PersistentVolumeClaim at the registry's storage
path. Keep the addon, its proxy and `localhost:5000` exactly as they are.

- **For:** smallest change; no renaming; push and pull paths stay the same.
- **Against:** the addon is labelled `Reconcile` and minikube re-applies its manifest on every
  `start`, which may strip the volume again. Whether it does has to be tested; if it does, 1A
  fails.

### 1B. Run the factory's own registry, managed by `cicd.ps1` — the fallback if 1A does not hold

Install a `registry:3` Deployment with a PersistentVolumeClaim and a NodePort Service into a
factory namespace, from a manifest under `.claude/cicd/k8s/`, applied idempotently by `cicd.ps1`
the same way it installs Unleash and Alloy. Disable the minikube addon once nothing uses it.
Kaniko pushes to the new Service's cluster address; the kubelet pulls from
`localhost:<nodePort>`, which the node's Docker daemon treats as an insecure-but-allowed local
registry, as it does `localhost:5000` today. `cicd.ps1` already reads the pull address from one
setting (`CICD_REGISTRY`), and the Tekton build task takes the push address from one place.

- **For:** the factory owns it, so nothing re-applies or removes it; it follows the pattern of the
  factory's other platform services; on a managed cluster it is replaced by ACR or ECR in one
  setting, which is the portability rule in the cicd-deployer's budget.
- **Against:** more work: a new manifest, two address changes, a one-off move of today's images,
  and the existing environments' image references change on their next deploy. It costs a little
  memory (the addon's registry already does).

### 1C. Keep the registry ephemeral and re-push after every start

Teach `cicd.ps1 start` to push back every image the node has cached under `localhost:5000/`,
as was done by hand on 2026-10-14.

- **For:** no new component.
- **Against:** only works while the node's cache survives, which a `minikube delete` or a
  recreated node does not; digests change on every re-push; it treats the symptom.

### Recommendation for fix 1

**1A first, because it is cheap, with 1B as the fallback.** Test 1A with a cluster restart. If
minikube's `start` removes the volume or the images, record that and do **1B**. Do not adopt 1C.

## Fix 2 — promote the exact image, and fail fast

### 2A. Copy the image reference from the previous environment, and check it before deploying — recommended

- `promote <project> <env>` reads the **full image reference** (`localhost:5000/pulse:cb886da`,
  not just the tag) from the previous environment's Deployment and deploys exactly that. No
  registry lookup, no guessing.
- `deploy` and `promote` both **check the image exists before applying anything**: in the
  registry for a registry reference, in the node's image store for a bare (docker-engine) name.
  If it is missing, stop at once with a message that says which image, where it was looked for,
  and the likely cause (for example "the registry was emptied; rebuild or re-push").
- The deploy task's rollout wait stops early when a pod reports `ErrImagePull` or
  `ImagePullBackOff`, instead of waiting out 5 minutes.

### 2B. Also pin promotions by digest

Promote by `image@sha256:…` taken from the previous environment's running pod, so the bytes are
guaranteed identical.

- **For:** the strongest form of "never rebuilt".
- **Against:** a digest changes whenever an image is re-pushed (as happened on 2026-10-14), so
  until fix 1 holds, a digest-pinned promotion would fail after any registry loss. Worth doing
  after fix 1, not with it.

### Recommendation for fix 2

**2A now.** Revisit 2B once fix 1 has been through a restart.

## Test plan

Fix 2 is tested from a scratch copy of `.claude/cicd/` (the pre-tool-use hook blocks agent edits
under `.claude/`). Fix 1's test restarts the cluster, which takes every environment down for a few
minutes and needs the owner's go-ahead at the time.

| # | Test | Pass |
|---|---|---|
| 1 | **Fix 1A, persistence.** Patch the registry with a PVC; push `pulse:cb886da` again; `minikube stop`, `cicd.ps1 start` | after the start, the Deployment still has the volume, and `v2/pulse/tags/list` still contains `cb886da` |
| 2 | If test 1 fails: **fix 1B**, then the same restart | the new registry still lists `cb886da` after the restart; `pulse` dev, qa and uat redeploy from it and pass their smokes |
| 3 | **Fix 2A, happy path.** `promote pulse uat` with the tag present | deploys the same image reference qa runs; node shows the same local image for qa and uat; smoke passes |
| 4 | **Fix 2A, missing image.** promote a tag that does not exist (on a throwaway project) | fails in under 30 s, before applying any manifest, naming the missing image |
| 5 | **Fix 2A, image-pull failure mid-rollout.** deploy a reference that exists in neither place, bypassing the pre-check | the deploy stops within 60 s of `ErrImagePull`, not after 5 minutes |
| 6 | **Docker engine still works.** `CICD_ENGINE=docker` build and deploy of the throwaway project | succeeds, using the bare node-loaded image |

Test results go into "Outcome". If any fails, it is recorded and that fix is not merged.

## Consequences

- With fix 1, a cluster restart or reboot no longer breaks promotions, and the kaniko cache
  survives, keeping repeat builds fast.
- With fix 2, a broken image reference costs seconds and says why, instead of a silent 5-minute
  wait.
- Record 0002's "nothing broke" result missed the registry. 0002 gets a short note pointing here.

## Rollout

Fix 2 and, if needed, fix 1B are code changes on their own branch and pull request with this
record linked. Fix 1A is a change to the running cluster, done during the test with the owner's
approval; if it holds, the patch is captured in `cicd.ps1` so it is re-applied after any `start`.

## Outcome

Test run 2026-10-14. Fix 1A was applied to the live cluster; fix 2A was tested from a scratch
copy of `.claude/cicd/` against a throwaway project (`tkdemo`) and the real `pulse`. The restart
in test 1 ran with the owner's go-ahead at the time.

| # | Test | Result | Pass? |
|---|---|---|---|
| 1 | **1A, persistence.** A 10Gi claim (`registry-data`, `standard` class) mounted at `/var/lib/registry`; `pulse:cb886da` pushed into it (same digest, `sha256:0eec14…`); then `minikube stop`, `cicd.ps1 start` | After the start the Deployment still had the volume, and the catalog still listed `pulse` and `tkdemo` with `pulse:cb886da`. minikube's start did **not** strip the volume. All pods Running; `smoke pulse dev`, `qa` and `uat` all passed | yes |
| 2 | 1B, only if test 1 failed | not needed | — |
| 3 | **2A, happy path.** `promote pulse uat` | Copied qa's exact reference `localhost:5000/pulse:cb886da`; dev, qa and uat all run local image `sha256:03f23a32e18f`; smoke passed; 20 s | yes |
| 4 | **2A, missing image.** (a) `promote tkdemo qa nosuchtag`; (b) dev pointed at `localhost:5000/tkdemo:gone`, then `promote tkdemo qa` | Both failed in **2–3 s** before applying anything (no `tkdemo-qa` namespace was created), naming the image and where it was looked for. (b) also showed the promotion copying the previous environment's reference | yes |
| 5 | **2A, pull failure mid-rollout.** A PipelineRun straight into the deploy task with `localhost:5000/tkdemo:gone`, bypassing the pre-check | The task failed **13 s** after applying, naming the pod and `ImagePullBackOff`, instead of waiting 300 s | yes |
| 6 | **Docker engine.** `CICD_ENGINE=docker` build and deploy of `tkdemo` | Built on the host, loaded into the node, deployed as the bare `tkdemo:t2` in 5 s | yes |

**Capturing 1A in `cicd.ps1`.** Because 1A held, it is now re-applied by the client so a cluster
created from scratch gets the volume too: `Ensure-RegistryStorage` runs on `cicd.ps1 start` and
before every Tekton run, and does nothing when the volume is already mounted. Tested by removing
the mount by hand (the claim stayed): the registry came up empty, and the next `cicd.ps1 start`
re-mounted the claim and the catalog returned with `pulse` and `tkdemo`. A second `start` was a
no-op. The first version of this step piped the JSON patch to `kubectl` on stdin, which Windows
`kubectl` does not accept; it failed with an error and left the registry without its volume until
it was re-mounted by hand a minute later. The version merged writes the patch to a temporary file.

**Not tested:** the host-path (docker engine) `Wait-Rollout` early stop on an image-pull failure.
The pre-check catches every missing image before it is applied, so reaching that loop needs the
image to vanish between the check and the pull; test 5 covered the same logic in the Tekton task.

**Still open, for a later record:** fix 2B (promote by digest), now that the registry keeps its
images.
