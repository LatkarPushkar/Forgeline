# 0002 — Grow the cluster to 6 GiB

| | |
|---|---|
| Status | **Accepted: option A** (2026-10-14, by the repo owner). Test plan run: **all seven steps passed**; see "Outcome" |
| Date | 2026-10-14 |
| Affects | the running minikube cluster; `.claude/cicd/cicd.ps1` (`CICD_MEMORY` default); possibly `%USERPROFILE%\.wslconfig` |
| Follows | [0001 — Kaniko build memory](0001-kaniko-build-memory.md), which made this a required follow-up |

## Context

### Why this is needed

Record 0001 measured one in-cluster build of `pulse` taking the cluster from 2.27 GiB to a
3.62 GiB peak, on a 4 GiB cluster with only `pulse` dev and qa deployed. The owner merged the
build fix with that margin and made growing the cluster a condition for deploying anything more:
`pulse` uat and prod, or a second project. `pulse` is now ready for uat (QA 56/56 green on
2026-10-14, all bugs closed), so this decision is next on its path.

`CLAUDE.md`, `.claude/cicd/README.md` and the cicd-deployer's budget all describe a **6 GB**
cluster. The README's setup step says `minikube start --memory=6144`, but `cicd.ps1` starts the
cluster with `CICD_MEMORY` defaulting to **4096**, and that is what the cluster got when it was
created on 2026-07-09.

### Measured on 2026-10-14

Three layers of memory sit between Windows and the pods, and each has its own ceiling:

| Layer | Ceiling | In use | Source |
|---|---|---|---|
| Windows host | 15.7 GB physical | 2.1 GB free | `Win32_ComputerSystem`, `Win32_OperatingSystem` |
| WSL2 VM (Docker Desktop) | 7.6 GiB (no `.wslconfig`, so WSL's default of half the host) + 2 GiB swap | 3.9 GiB available, 626 MiB of swap in use | `free -m` in the VM |
| minikube container | **4 GiB** (`memory.max` = 4294967296), memory+swap also 4 GiB | 2.47 GiB | `docker inspect`, `docker stats` |

Also inside the same WSL2 VM, outside minikube: **Penpot** (about 1.27 GiB, the backend alone
962 MiB) and `connectorhub`'s local Postgres and Mailpit (about 70 MiB).

### A finding that changes how the budget works

Kubernetes reports the node's capacity as **7.6 GiB** (`capacity` = `allocatable` = 7970468Ki):
it reads the WSL2 VM's memory, not the minikube container's 4 GiB ceiling. So the scheduler
would happily place pods whose requests add up to more than the cluster can hold, and the
kubelet's memory-pressure eviction never fires before the kernel kills something inside the
4 GiB container. That is why the 0001 build was OOM-killed instead of evicted or refused.

The consequence: **the only thing protecting this cluster is the limits we declare.** The
cicd-deployer's rule to constrain limits as well as requests is not optional here, and the
cluster's real size has to be known and written down, because Kubernetes will not tell anyone.

## Options

### A. Raise the running container's limit to 6 GiB in place — recommended

`docker update --memory 6g --memory-swap 6g minikube` changes the container's cgroup limit while
it runs. Nothing restarts and nothing is lost: the pods, both `pulse` databases, Tekton, Unleash,
Alloy and the registry's images all stay. Docker keeps the new limit in the container's
configuration, so it should survive `minikube stop` / `start`, which reuse the same container.
That has to be confirmed by the test below.

Then change `cicd.ps1`'s `CICD_MEMORY` default from 4096 to 6144, so a cluster created in future
matches this one and the documents.

- **For:** no downtime, no rebuild of the platform, fully reversible with the same command and
  `4g`. The documents become true without being edited.
- **Against:** the WSL2 VM has 7.6 GiB. A 6 GiB minikube plus Penpot (1.3 GiB) leaves about
  0.3 GiB for the Docker engine and the VM itself if both are ever full at once. Under pressure
  the VM swaps (2 GiB available) and slows down instead of killing, but it is tight.
- **Unknown until tested:** whether minikube re-applies 4 GiB on its own at the next `start`.

### B. Option A plus a larger WSL2 VM

Add `%USERPROFILE%\.wslconfig` with `memory=10GB`, then run `wsl --shutdown` so it takes effect.

- **For:** room for minikube at 6 GiB *and* Penpot and the Docker engine, without swapping.
- **Against:** Windows keeps about 5.7 GB of the 15.7 GB host, and it has 2.1 GB free today.
  `wsl --shutdown` stops Docker Desktop and every container, including the cluster, for a few
  minutes (data is kept). It affects everything else that runs in WSL on this machine.

### C. Recreate the cluster at 6 GiB

`minikube delete`, then `minikube start --memory=6144`.

- **For:** a clean cluster whose minikube configuration says 6 GiB.
- **Against:** destroys everything in it: Tekton, Unleash and its flags, Alloy, the registry's
  images, and the `pulse` dev and qa databases. All of it has to be reinstalled and redeployed.
  The pre-tool-use hook blocks `minikube delete` for agents, so the owner would run it by hand.
  It gets the same 6 GiB as option A at a much higher cost.

### D. Stay at 4 GiB and run fewer environments

Keep uat and prod scaled to zero except during a promotion, and build on the docker engine.

- **For:** no change to the cluster.
- **Against:** breaks the factory's model of four standing environments, and gives up the
  in-cluster builds that Tekton was wired in for. It postpones the problem.

## Recommendation

1. **Option A** now: raise the running cluster to 6 GiB in place, and change the `cicd.ps1`
   default to 6144.
2. Watch the WSL2 VM during the test below. If its available memory drops under 1 GiB while a
   build runs, come back to this record for **option B**. Do not go to C to get the same 6 GiB.

## Test plan for option A

| Step | How | Pass |
|---|---|---|
| 1. Baseline | `docker inspect minikube`, `docker stats`, `free -m` in the VM, all pods | recorded |
| 2. Raise the limit | `docker update --memory 6g --memory-swap 6g minikube` | command succeeds |
| 3. Limit took effect | `docker inspect` memory, and `memory.max` inside the container | both 6442450944 |
| 4. Nothing broke | API `readyz`; every pod Running; `cicd.ps1 smoke pulse dev` and `smoke pulse qa` | `ok`; all Running; both smokes pass |
| 5. Build headroom | rebuild `pulse` `cb886da` through Tekton, sampling memory every 5 s as in 0001 | build succeeds; cluster peak below 5.4 GiB (90% of 6 GiB); VM available memory stays above 1 GiB; API healthy throughout |
| 6. Survives a restart | `minikube stop`, then `cicd.ps1 start` | memory still 6442450944; all pods Running again; both smokes pass |
| 7. Script default | `CICD_MEMORY` default 4096 → 6144 in `.claude/cicd/cicd.ps1` | `cicd.ps1 test` still reports CI/CD ready |

Step 6 takes every environment down for a few minutes. It is the only step with downtime, and it
needs the owner's go-ahead at the time it runs.

**Rollback:** `docker update --memory 4g --memory-swap 4g minikube` at any step, and revert the
`cicd.ps1` default.

If step 5 or 6 fails, the record is updated with what was seen and the `cicd.ps1` change is not
merged.

## Consequences

- The cluster is the 6 GiB the documents already describe, with room for one in-cluster build
  plus `pulse` uat and prod.
- The WSL2 VM becomes the tighter ceiling. Penpot is the biggest neighbour; stopping it when no
  design work is running frees 1.3 GiB.
- Kubernetes still reports 7.6 GiB of capacity regardless of this decision. Declared limits
  remain the only real protection. A follow-up could set the kubelet's reservations so the
  scheduler sees the true size; it is out of scope here.
- Still open from 0001, unchanged by this record: `tekton-pipelines-remote-resolvers` carries a
  4Gi memory limit, which on a 6 GiB cluster is still two thirds of the node.

## Rollout

The `cicd.ps1` default changes on its own branch and pull request, with this record linked. The
`docker update` is an operation on the running cluster, done during the test with the owner's
approval, not a code change.

## Outcome

Test run 2026-10-14, on the live cluster, with the owner's approval of option A and, separately,
of the restart in step 6.

| Step | Result | Pass? |
|---|---|---|
| 1. Baseline | container 4 GiB (memory+swap 4 GiB); cluster using 2.50 GiB; VM 3.87 GiB available, 626 MiB of swap in use | recorded |
| 2. Raise the limit | `docker update --memory 6g --memory-swap 6g minikube` succeeded; nothing restarted | yes |
| 3. Limit took effect | `docker inspect` memory = memory+swap = 6442450944; `memory.max` inside the container = 6442450944 | yes |
| 4. Nothing broke | API `readyz` ok; every pod Running (the only exception was the OOM-killed build pod from record 0001); `smoke pulse dev` and `smoke pulse qa` both passed | yes |
| 5. Build headroom | TaskRun `build-pulse-6hdwb` succeeded in 1 min 59 s. Cluster peak **4.11 GiB** of 6 GiB (68%), against the 5.4 GiB mark. VM available memory never fell below **3.87 GiB**. API `ok` on 11 of 11 checks | yes, with a caveat |
| 6. Survives a restart | `minikube stop`, then `cicd.ps1 start`: the container kept 6442450944 while stopped and after starting, even though `cicd.ps1` still passed its old `--memory=4096` default (minikube does not resize an existing container). All platform and `pulse` pods Running again within about 30 s; API ok; `smoke pulse qa` passed at once, `smoke pulse dev` passed on a second try a minute later, once the app had finished starting | yes |
| 7. Script default | `CICD_MEMORY` default 4096 → 6144 in `.claude/cicd/cicd.ps1`; `cicd.ps1 test` still reports CI/CD ready | yes |

**Caveat on step 5.** The rebuild reused kaniko's layer cache from record 0001's build (12 cached
layers; 1 min 59 s against 6 min 27 s cold), so its 4.11 GiB peak is lighter than a first build
of a new project. Record 0001's cold build rose about 1.35 GiB above its baseline. The same rise
from today's 2.5 GiB baseline would land near 3.9 GiB, and even 0001's absolute peak (3.62 GiB)
plus `pulse` uat and prod (about 0.7 GiB of limits) stays under the 5.4 GiB mark.

**Verdict: option A passes.** The cluster is 6 GiB, matching `CLAUDE.md`, the deploy README and
the cicd-deployer's budget. `pulse` uat and prod can now be deployed with a build still fitting.

Still open after this record:

- Kubernetes still reports 7.6 GiB of capacity (it reads the WSL2 VM). Declared limits remain the
  only real protection.
- `tekton-pipelines-remote-resolvers` still carries a 4Gi memory limit.
- The minikube profile's own configuration still says 4096; only the container was changed. A
  future `minikube delete` and `start` would use `cicd.ps1`'s new 6144 default.

## Later finding

Step 6's restart emptied the cluster registry: minikube's registry addon had no persistent
volume, so every image in it was lost. This record's "nothing broke" check looked at pods, the
API and smoke tests, not the registry, and missed it. It surfaced the same day as a failed
promotion of `pulse` to uat. See [0003 — Keep registry images across restarts, and promote the
exact image](0003-registry-persistence-and-promote.md).
