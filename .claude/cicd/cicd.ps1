# =====================================================================
# Factory CI/CD client - local minikube deploys + in-cluster monitoring
# =====================================================================
# Usage:
#   cicd.ps1 test                      Verify docker/minikube/kubectl/cluster/creds
#   cicd.ps1 start                     Start the minikube cluster (idempotent)
#   cicd.ps1 build <project> [tag]     Build the image ONCE: kaniko in-cluster via
#                                      Tekton, pushed to the cluster registry (or
#                                      docker build + minikube image load - see ENGINES)
#   cicd.ps1 deploy <project> [env] [tag]   Apply deploy/k8s/*.yaml into the env's
#                                      namespace + wait for rollout (env: dev|qa|uat|prod,
#                                      default dev; legacy single-ns manifests without
#                                      __NS__ deploy to ns=<project> as before)
#   cicd.ps1 promote <project> <env> [tag]  Deploy the SAME image tag already running
#                                      in the previous env (dev->qa->uat->prod) into
#                                      <env> - artifact promotion, never a rebuild
#   cicd.ps1 smoke <project> [env]     Port-forward + probe /health and /metrics
#   cicd.ps1 status <project> [env]    Rollout + pod summary
#   cicd.ps1 url <project> [env]       Print the persistent-access command
#   cicd.ps1 open <project> <env>      Start (or reuse) a direct tunnel to the env and
#                                      print "URL http://127.0.0.1:<port>"
#   cicd.ps1 close <project> [env]     Stop the direct tunnels open recorded
#   cicd.ps1 gateway [start|status|stop]  The shared gateway: fixed addresses
#                                      http://<env>.<project>.localhost:8088 for every
#                                      project (ingress add-on + one port-forward)
#   cicd.ps1 expose <project> [env]    Add the env's (or every deployed env's) Ingress
#                                      for its fixed address; deploy/promote do this
#                                      themselves once the gateway is installed
#                                      (docs/decisions/0005-environment-links-in-the-console.md)
#   cicd.ps1 undeploy <project> [env]  Delete the project (env) namespace
#   cicd.ps1 monitor                   Install/update Grafana Alloy in-cluster
#   cicd.ps1 flags                     Install/update the shared Unleash
#                                      feature-flag server (ns factory-flags)
#
# ENGINES - build, deploy and promote run on one of two engines, chosen by
# CICD_ENGINE = auto (default) | tekton | docker:
#   tekton  kaniko builds in-cluster and pushes to the minikube registry; deploy
#           and promote run the factory-promote Pipeline (apply + rollout + an
#           in-cluster smoke). Definitions live in tekton/*.yaml and are applied
#           on every run, so editing them needs no separate install step.
#   docker  the original host path: docker build + minikube image load, manifests
#           applied from this machine.
#   auto    tekton when the cluster has Tekton + the registry addon, else docker.
# Only an UNAVAILABLE Tekton falls back. A pipeline that runs and fails is a real
# failure and is never silently retried on the other engine.
# The engines interoperate per tag: deploy/promote look the tag up in the cluster
# registry and pull from there if it was built by Tekton, else use the node-loaded
# image - so a project can change engine between waves.
#
# Tag defaults to the short git SHA of output/<project>.
# Multi-env model: manifests carry __NS__ / __TAG__ / __UNLEASH_ENV__ /
# __PROMJOB__ placeholders. Namespace = <project>-<env>. Unleash env =
# development everywhere except prod (production). Prometheus job label =
# <project> in prod (the App dashboard's contract) and <project>-<env>
# elsewhere.
# Grafana metrics credentials (GRAFANA_PROM_URL / GRAFANA_PROM_USER /
# GRAFANA_PUSH_TOKEN) are read from ..\grafana\config.local.ps1 and are
# OPTIONAL - without them `monitor` is skipped, deploys still work.
#
# Rules: ASCII only. Never redirect a native exe's stderr. Check
# $LASTEXITCODE after every native call. Secrets never appear on a
# command line - the monitoring Secret is piped to kubectl via stdin.
# =====================================================================

param(
    [Parameter(Mandatory = $true, Position = 0)][string]$Command,
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$Args
)

$ErrorActionPreference = "Stop"

# --- config ----------------------------------------------------------
$grafanaConfig = Join-Path $PSScriptRoot "..\grafana\config.local.ps1"
if (Test-Path $grafanaConfig) { . $grafanaConfig }
# PostHog config supplies the app's publishable phc_ key (POSTHOG_PROJECT_KEY),
# which the deploy injects into __POSTHOG_KEY__ for analytics-enabled envs only.
$posthogConfig = Join-Path $PSScriptRoot "..\posthog\config.local.ps1"
if (Test-Path $posthogConfig) { . $posthogConfig }
$localConfig = Join-Path $PSScriptRoot "config.local.ps1"
if (Test-Path $localConfig) { . $localConfig }

$FactoryRoot     = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$MinikubeProfile = if ($env:MINIKUBE_PROFILE) { $env:MINIKUBE_PROFILE } else { "minikube" }
# 6 GiB: the cluster budget in CLAUDE.md and the cicd-deployer assumes it, and one in-cluster
# build needs it (docs/decisions/0002-cluster-memory-6gib.md). Only used when minikube CREATES
# the cluster; an existing cluster keeps its size (raise one in place with
# `docker update --memory 6g --memory-swap 6g minikube`).
$CicdMemory      = if ($env:CICD_MEMORY) { $env:CICD_MEMORY } else { "6144" }
$CicdCpus        = if ($env:CICD_CPUS) { $env:CICD_CPUS } else { "2" }
$RolloutTimeout  = if ($env:CICD_ROLLOUT_TIMEOUT) { $env:CICD_ROLLOUT_TIMEOUT } else { "180" }
$MonitorNs       = "factory-monitoring"
$CicdEngine      = if ($env:CICD_ENGINE) { $env:CICD_ENGINE.ToLower() } else { "auto" }
$TektonNs        = "factory-cicd"
$TektonDir       = Join-Path $PSScriptRoot "tekton"
# One kaniko build on a throttled CPU is slow; the timeout is generous on purpose.
$TektonTimeout   = if ($env:CICD_TEKTON_TIMEOUT) { [int]$env:CICD_TEKTON_TIMEOUT } else { 1800 }
$TektonKeepRuns  = 5
# The name the KUBELET pulls from (minikube registry addon's node-local proxy).
$RegistryPull    = if ($env:CICD_REGISTRY) { $env:CICD_REGISTRY } else { "localhost:5000" }

# --- tool discovery (fresh winget installs miss stale PATHs) ---------
function Find-Exe([string]$Name, [string[]]$ExtraDirs) {
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $probes = @(
        "$env:LOCALAPPDATA\Microsoft\WinGet\Links\$Name.exe",
        "$env:ProgramFiles\WinGet\Links\$Name.exe"
    ) + ($ExtraDirs | ForEach-Object { Join-Path $_ "$Name.exe" })
    foreach ($p in $probes) {
        if ($p -and (Test-Path $p)) { return $p }
    }
    return $null
}

$DockerExe   = Find-Exe "docker"   @("$env:ProgramFiles\Docker\Docker\resources\bin")
$MinikubeExe = Find-Exe "minikube" @("$env:ProgramFiles\Kubernetes\Minikube")
$KubectlExe  = Find-Exe "kubectl"  @("$env:ProgramFiles\Docker\Docker\resources\bin")
# Git Bash specifically, for tekton/sync-source.sh. Never resolve `bash` from PATH:
# on Windows that is usually System32\bash.exe, the WSL launcher.
$GitBashExe  = @("$env:ProgramFiles\Git\bin\bash.exe", "${env:ProgramFiles(x86)}\Git\bin\bash.exe", "$env:LOCALAPPDATA\Programs\Git\bin\bash.exe") |
    Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

function Assert-Tools {
    $missing = @()
    if (-not $DockerExe)   { $missing += "docker (install Docker Desktop)" }
    if (-not $MinikubeExe) { $missing += "minikube" }
    if (-not $KubectlExe)  { $missing += "kubectl" }
    if ($missing.Count -gt 0) {
        Write-Error ("Missing tools: " + ($missing -join ", ") + ". See .claude/cicd/README.md for setup.")
        exit 1
    }
}

# --- helpers ---------------------------------------------------------
function Test-DockerDaemon {
    if (-not $DockerExe) { return $false }
    & $DockerExe info --format "{{.ServerVersion}}" | Out-Null
    return ($LASTEXITCODE -eq 0)
}

function Test-ClusterRunning {
    if (-not $MinikubeExe) { return $false }
    $state = & $MinikubeExe status -p $MinikubeProfile --format "{{.Host}}"
    if ($LASTEXITCODE -ne 0) { return $false }
    return ("$state".Trim() -eq "Running")
}

function Ensure-Cluster {
    Assert-Tools
    if (Test-ClusterRunning) { return }
    Write-Host "Starting minikube cluster (this can take a few minutes)..."
    & $MinikubeExe start -p $MinikubeProfile --driver=docker --memory=$CicdMemory --cpus=$CicdCpus
    if ($LASTEXITCODE -ne 0) { Write-Error "minikube start failed (exit $LASTEXITCODE)."; exit 1 }
}

function Get-ProjectDir([string]$Project) {
    if (-not $Project) { Write-Error "Project name required."; exit 1 }
    $dir = Join-Path $FactoryRoot "output\$Project"
    if (-not (Test-Path $dir)) { Write-Error "No such project: $dir"; exit 1 }
    return $dir
}

function Get-ProjectTag([string]$Project, [string]$Tag) {
    if ($Tag) { return $Tag }
    $dir = Get-ProjectDir $Project
    $sha = & git -C $dir rev-parse --short HEAD
    if ($LASTEXITCODE -ne 0 -or -not $sha) {
        Write-Error "Cannot derive tag: $dir is not a git repo with commits. Pass a tag explicitly."
        exit 1
    }
    return "$sha".Trim()
}

function Test-PromCreds {
    return ([bool]$env:GRAFANA_PROM_URL -and [bool]$env:GRAFANA_PROM_USER -and [bool]$env:GRAFANA_PUSH_TOKEN)
}

# --- multi-env helpers ------------------------------------------------
$KnownEnvs = @("dev", "qa", "uat", "prod")
$EnvChain  = @{ qa = "dev"; uat = "qa"; prod = "uat" }

# Parse an optional env from a positional arg; returns @(env, restIndex).
function Get-EnvArg([string]$Candidate, [string]$Default) {
    if ($Candidate -and ($KnownEnvs -contains $Candidate.ToLower())) {
        return @($Candidate.ToLower(), $true)
    }
    return @($Default, $false)
}

function Get-EnvNamespace([string]$Project, [string]$EnvName) {
    return "$Project-$EnvName"
}

function Get-UnleashEnvFor([string]$EnvName) {
    if ($EnvName -eq "prod") { return "production" } else { return "development" }
}

function Get-PromJobFor([string]$Project, [string]$EnvName) {
    if ($EnvName -eq "prod") { return $Project } else { return "$Project-$EnvName" }
}

# Product analytics is enabled per-env: the app's publishable phc_ key is injected
# ONLY into the "analytics envs" (default uat + prod), and left empty elsewhere so
# dev/qa test traffic never pollutes the product-analytics data. Envs are
# overridable via POSTHOG_ANALYTICS_ENVS; the key comes from the posthog config's
# POSTHOG_PROJECT_KEY (or POSTHOG_APP_KEY). Missing key => empty everywhere (off).
function Get-PostHogKeyFor([string]$EnvName) {
    $key = if ($env:POSTHOG_APP_KEY) { $env:POSTHOG_APP_KEY } else { $env:POSTHOG_PROJECT_KEY }
    if (-not $key) { return "" }
    $spec = if ($env:POSTHOG_ANALYTICS_ENVS) { $env:POSTHOG_ANALYTICS_ENVS } else { "uat,prod" }
    $envs = @($spec -split "," | ForEach-Object { $_.Trim().ToLower() })
    if ($envs -contains $EnvName.ToLower()) { return $key }
    return ""
}

# Substitute all placeholders and apply the project's manifests into an env.
function Deploy-ToEnv([string]$Project, [string]$EnvName, [string]$Tag, [string]$Image) {
    $dir = Get-ProjectDir $Project
    $k8sDir = Join-Path $dir "deploy\k8s"
    if (-not (Test-Path $k8sDir)) { Write-Error "No manifests at $k8sDir"; exit 1 }
    Ensure-Cluster

    $files = @()
    $nsFile = Join-Path $k8sDir "namespace.yaml"
    if (Test-Path $nsFile) { $files += Get-Item $nsFile }
    $files += Get-ChildItem $k8sDir -Filter *.yaml | Where-Object { $_.Name -ne "namespace.yaml" } | Sort-Object Name

    $raw = ($files | ForEach-Object { Get-Content $_.FullName -Raw }) -join "`n---`n"
    $multiEnv = ($raw -match "__NS__")
    $ns = if ($multiEnv) { Get-EnvNamespace $Project $EnvName } else { $Project }

    $docs = $raw -replace "__TAG__", $Tag
    if ($multiEnv) {
        $docs = $docs -replace "__NS__", $ns
        $docs = $docs -replace "__UNLEASH_ENV__", (Get-UnleashEnvFor $EnvName)
        $docs = $docs -replace "__PROMJOB__", (Get-PromJobFor $Project $EnvName)
    }
    # Analytics key per-env (empty on dev/qa; the phc_ key on uat/prod). Safe
    # no-op when the manifest has no __POSTHOG_KEY__ placeholder.
    $docs = $docs -replace "__POSTHOG_KEY__", (Get-PostHogKeyFor $EnvName)
    # Point the manifests' bare <project>:<tag> at the exact image this deploy resolved
    # (Resolve-DeployImage): the cluster registry for a tekton-built tag, or the node's
    # own store for a docker-engine image.
    $repo = (Split-ImageRef $Image)[0]
    if ($repo -ne $Project) {
        $docs = $docs -replace ("image:\s*" + [regex]::Escape($Project) + ":"), "image: ${repo}:"
    }
    Invoke-KubectlStdin $docs

    Wait-Rollout $Project $ns $Image
    Write-Host "OK - deployed $Image to namespace $ns"
}

# Wait for the deployment to roll out, but stop as soon as a pod of THIS image reports that it
# cannot be pulled: Kubernetes knows within seconds, and waiting out the full rollout timeout
# only hides the cause (docs/decisions/0003-registry-persistence-and-promote.md).
function Wait-Rollout([string]$Project, [string]$Ns, [string]$Image) {
    $deadline = (Get-Date).AddSeconds([int]$RolloutTimeout)
    while ($true) {
        & $KubectlExe rollout status "deployment/$Project" -n $Ns --timeout=5s | Out-Null
        if ($LASTEXITCODE -eq 0) { return }
        $rows = & $KubectlExe get pods -n $Ns -o "jsonpath={range .items[*]}{.metadata.name}|{.spec.initContainers[*].image} {.spec.containers[*].image}|{.status.initContainerStatuses[*].state.waiting.reason} {.status.containerStatuses[*].state.waiting.reason}{'\n'}{end}"
        foreach ($row in @($rows)) {
            $pod, $images, $reasons = "$row" -split "\|", 3
            if (" $images " -notlike "* $Image *") { continue }
            $bad = [regex]::Match("$reasons", "ErrImagePull|ImagePullBackOff|InvalidImageName|ErrImageNeverPull").Value
            if ($bad) {
                Write-Error "Pod $pod in $Ns cannot pull $Image ($bad). The image is not where the deployment points. Try: kubectl describe pod $pod -n $Ns"
                exit 1
            }
        }
        if ((Get-Date) -gt $deadline) { Write-Error "Rollout of $Image in $Ns did not finish within ${RolloutTimeout}s. Try: kubectl describe pods -n $Ns"; exit 1 }
        Start-Sleep -Seconds 3
    }
}

# Read the image tag currently running in an env's deployment.
function Get-RunningTag([string]$Project, [string]$EnvName) {
    $ns = Get-EnvNamespace $Project $EnvName
    $img = & $KubectlExe get deployment $Project -n $ns -o jsonpath='{.spec.template.spec.containers[0].image}'
    if ($LASTEXITCODE -ne 0 -or -not $img) {
        Write-Error "Cannot read running image in $ns - is $EnvName deployed?"
        exit 1
    }
    return ("$img".Trim() -split ":")[-1]
}

# Pipe a manifest string to kubectl apply via stdin - nothing sensitive
# ever appears on a process command line (factory-audit.log logs those).
function Invoke-KubectlStdin([string]$Manifest) {
    $Manifest | & $KubectlExe apply -f -
    if ($LASTEXITCODE -ne 0) { Write-Error "kubectl apply (stdin) failed (exit $LASTEXITCODE)."; exit 1 }
}

# --- tekton engine ----------------------------------------------------
function Test-TektonAvailable {
    if (-not $KubectlExe -or -not $GitBashExe) { return $false }
    if (-not (Test-ClusterRunning)) { return $false }
    $crds = & $KubectlExe api-resources --api-group=tekton.dev -o name
    if ($LASTEXITCODE -ne 0 -or -not ("$crds" -match "pipelineruns")) { return $false }
    $reg = & $KubectlExe get svc registry -n kube-system --ignore-not-found -o name
    return ($LASTEXITCODE -eq 0 -and [bool]$reg)
}

# Which engine this invocation uses. Starts the cluster first: a stopped cluster
# must not be mistaken for "no Tekton".
function Get-Engine {
    if ($CicdEngine -eq "docker") { return "docker" }
    if (@("auto", "tekton") -notcontains $CicdEngine) {
        Write-Error "CICD_ENGINE must be auto, tekton or docker (got '$CicdEngine')."; exit 1
    }
    Ensure-Cluster
    if (Test-TektonAvailable) { return "tekton" }
    if ($CicdEngine -eq "tekton") {
        Write-Error "CICD_ENGINE=tekton but Tekton is not usable here. Needs: Tekton Pipelines installed, the minikube 'registry' addon enabled, and Git Bash. Run 'cicd.ps1 test' for which is missing."
        exit 1
    }
    Write-Host "NOTE - Tekton not available on this cluster; using the docker engine."
    return "docker"
}

# The repo a tag should be pulled from: the cluster registry if the tekton engine
# pushed it there, else the bare project name (an image loaded into the node).
function Get-ImageRepo([string]$Project, [string]$Tag) {
    $registry = "/api/v1/namespaces/kube-system/services/registry:80/proxy/v2"
    $reg = & $KubectlExe get svc registry -n kube-system --ignore-not-found -o name
    if ($LASTEXITCODE -ne 0 -or -not $reg) { return $Project }
    # Ask the catalog first: tags/list on an unknown repo is a 404, which kubectl
    # reports on stderr - noise on every deploy of a docker-built project.
    try {
        $catalog = & $KubectlExe get --raw "$registry/_catalog?n=1000"
        if ($LASTEXITCODE -ne 0 -or @(("$catalog" | ConvertFrom-Json).repositories) -notcontains $Project) { return $Project }
        $list = & $KubectlExe get --raw "$registry/$Project/tags/list"
        if ($LASTEXITCODE -eq 0 -and @(("$list" | ConvertFrom-Json).tags) -contains $Tag) { return "$RegistryPull/$Project" }
    } catch {}
    return $Project
}

# "localhost:5000/pulse:cb886da" -> @("localhost:5000/pulse", "cb886da"). Splits at the last
# colon after the last slash, because a registry host may carry a port.
function Split-ImageRef([string]$Image) {
    $slash = $Image.LastIndexOf("/")
    $colon = $Image.LastIndexOf(":")
    if ($colon -le $slash) { return @($Image, "latest") }
    return @($Image.Substring(0, $colon), $Image.Substring($colon + 1))
}

# The full image reference an environment's deployment runs.
function Get-RunningImage([string]$Project, [string]$EnvName) {
    $ns = Get-EnvNamespace $Project $EnvName
    $img = & $KubectlExe get deployment $Project -n $ns -o jsonpath='{.spec.template.spec.containers[0].image}'
    if ($LASTEXITCODE -ne 0 -or -not $img) {
        Write-Error "Cannot read the image running in $ns - is $EnvName deployed?"
        exit 1
    }
    return "$img".Trim()
}

# Fail before anything is applied if the image cannot be pulled: from the cluster registry
# for a registry reference, from the node's own store for a bare (docker-engine) name.
function Assert-ImageAvailable([string]$Image) {
    $repo, $tag = Split-ImageRef $Image
    $prefix = "$RegistryPull/"
    if ($repo.StartsWith($prefix)) {
        $name = $repo.Substring($prefix.Length)
        $tags = @()
        try {
            $catalog = & $KubectlExe get --raw "/api/v1/namespaces/kube-system/services/registry:80/proxy/v2/_catalog?n=1000"
            if ($LASTEXITCODE -eq 0 -and @(("$catalog" | ConvertFrom-Json).repositories) -contains $name) {
                $list = & $KubectlExe get --raw "/api/v1/namespaces/kube-system/services/registry:80/proxy/v2/$name/tags/list"
                if ($LASTEXITCODE -eq 0) { $tags = @(("$list" | ConvertFrom-Json).tags) }
            }
        } catch {}
        if ($tags -notcontains $tag) {
            Write-Error "$Image is not in the cluster registry, so nothing could pull it. If the registry lost its images, push the node's cached copy back (minikube ssh -- docker push $Image) or rebuild with 'cicd.ps1 build'. Nothing was deployed."
            exit 1
        }
        return
    }
    & $MinikubeExe -p $MinikubeProfile ssh -- docker image inspect --format "{{.Id}}" $Image | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Error "$Image is neither in the cluster registry nor loaded on the node, so nothing could pull it. Build it first with 'cicd.ps1 build'. Nothing was deployed."
        exit 1
    }
}

# The exact image a deploy will run. A promotion with no explicit tag copies the previous
# environment's full image reference, so qa, uat and prod run what the gate before them
# verified rather than a re-derived name. Otherwise the tag is looked up: the cluster registry
# if the tekton engine built it, else the node-loaded image.
function Resolve-DeployImage([string]$Project, [string]$Tag, [string]$FromEnv) {
    $image = if ($FromEnv) { Get-RunningImage $Project $FromEnv } else { "$(Get-ImageRepo $Project $Tag):$Tag" }
    Assert-ImageAvailable $image
    return $image
}

# Values end up inside generated YAML and image references - keep them boring.
function Assert-TektonSafe([string]$Label, [string]$Value) {
    if ($Value -notmatch '^[A-Za-z0-9][A-Za-z0-9_.-]*$') {
        Write-Error "$Label '$Value' is not usable as a Tekton parameter (letters, digits, '.', '_' and '-' only)."
        exit 1
    }
}

# Apply the factory's Tasks and Pipelines so the cluster always runs what is in
# tekton/*.yaml. Idempotent; replaces a separate install step.
function Ensure-TektonObjects {
    foreach ($f in @("00-rbac.yaml", "10-tasks.yaml", "20-pipelines.yaml")) {
        & $KubectlExe apply -f (Join-Path $TektonDir $f) | Out-Null
        if ($LASTEXITCODE -ne 0) { Write-Error "Applying tekton/$f failed (exit $LASTEXITCODE)." ; exit 1 }
    }
    Ensure-RegistryStorage
}

# Give minikube's registry addon a persistent volume if it does not have one, so its images
# survive a cluster restart (docs/decisions/0003-registry-persistence-and-promote.md). The addon
# ships without one; a cluster created from scratch needs this once, after which it holds across
# restarts. Cheap when already done: one read of the Deployment. A cluster without the addon is
# left alone.
function Ensure-RegistryStorage {
    $vols = & $KubectlExe get deployment registry -n kube-system --ignore-not-found -o jsonpath='{.spec.template.spec.volumes[*].name}'
    if ($LASTEXITCODE -ne 0) { return }
    $exists = & $KubectlExe get deployment registry -n kube-system --ignore-not-found -o name
    if (-not $exists -or ("$vols" -split " ") -contains "registry-data") { return }
    & $KubectlExe apply -f (Join-Path $PSScriptRoot "k8s\registry-storage.yaml") | Out-Null
    if ($LASTEXITCODE -ne 0) { Write-Error "Creating the registry's volume claim failed (exit $LASTEXITCODE)."; exit 1 }
    # JSON patch from a file: a JSON argument does not survive Windows PowerShell's native
    # quoting, and kubectl on Windows cannot read --patch-file from stdin.
    $patch = '[{"op":"add","path":"/spec/template/spec/volumes","value":[{"name":"registry-data","persistentVolumeClaim":{"claimName":"registry-data"}}]},{"op":"add","path":"/spec/template/spec/containers/0/volumeMounts","value":[{"name":"registry-data","mountPath":"/var/lib/registry"}]}]'
    $patchFile = [System.IO.Path]::GetTempFileName()
    try {
        [System.IO.File]::WriteAllText($patchFile, $patch)
        & $KubectlExe patch deployment registry -n kube-system --type=json "--patch-file=$patchFile" | Out-Null
        $code = $LASTEXITCODE
    } finally {
        Remove-Item $patchFile -ErrorAction SilentlyContinue
    }
    if ($code -ne 0) { Write-Error "Mounting the registry's volume failed (exit $code)."; exit 1 }
    & $KubectlExe rollout status deployment/registry -n kube-system --timeout=120s | Out-Null
    Write-Host "NOTE - mounted the cluster registry's persistent volume. Images pushed while it was missing were lost with the old container; rebuild or re-push any that a deploy reports missing."
}

# Copy the project's working tree into the shared source workspace (see
# tekton/sync-source.sh for why this streams tar instead of `kubectl cp`).
function Sync-TektonSource([string]$Project) {
    $dir = (Get-ProjectDir $Project) -replace "\\", "/"
    $script = (Join-Path $TektonDir "sync-source.sh") -replace "\\", "/"
    & $GitBashExe $script $dir $TektonNs
    if ($LASTEXITCODE -ne 0) { Write-Error "Copying the source into the Tekton workspace failed (exit $LASTEXITCODE)."; exit 1 }
}

# Create a TaskRun/PipelineRun from generated YAML (stdin) and return its
# resource name, e.g. pipelinerun.tekton.dev/deploy-pulse-qa-x7k2p.
function Start-TektonRun([string]$Manifest) {
    $ref = $Manifest | & $KubectlExe create -f - -o name
    if ($LASTEXITCODE -ne 0 -or -not $ref) { Write-Error "Could not create the Tekton run (exit $LASTEXITCODE)."; exit 1 }
    return "$ref".Trim()
}

function Show-TektonLogs([string]$Ref) {
    $kind, $name = $Ref -split "/", 2
    $label = if ($kind -like "pipelinerun*") { "tekton.dev/pipelineRun=$name" } else { "tekton.dev/taskRun=$name" }
    # Tekton's own verdict per task first: a step that never started (image pull,
    # scheduling, quota) has no container logs, only this message.
    Write-Host "----- status: $Ref -----"
    if ($kind -like "pipelinerun*") {
        & $KubectlExe get taskrun -n $TektonNs -l $label -o "jsonpath={range .items[*]}{.metadata.name}: {.status.conditions[0].reason} - {.status.conditions[0].message}{'\n'}{end}"
    } else {
        & $KubectlExe get $Ref -n $TektonNs -o "jsonpath={.metadata.name}: {.status.conditions[0].reason} - {.status.conditions[0].message}{'\n'}"
    }
    Write-Host "----- logs: $Ref -----"
    & $KubectlExe logs -n $TektonNs -l $label --all-containers --prefix --tail=120
    Write-Host "----- end logs -----"
}

# Block until the run succeeds; print its logs and exit 1 if it fails or times out.
function Wait-TektonRun([string]$Ref, [string]$What) {
    $started = Get-Date
    $lastNote = $started
    while ($true) {
        $st = & $KubectlExe get $Ref -n $TektonNs -o "jsonpath={.status.conditions[0].status}/{.status.conditions[0].reason}"
        if ($LASTEXITCODE -ne 0) { Write-Error "Lost track of $Ref (exit $LASTEXITCODE)."; exit 1 }
        $status, $reason = "$st" -split "/", 2
        if ($status -eq "True") { return }
        if ($status -eq "False") {
            Show-TektonLogs $Ref
            Write-Error "$What failed in Tekton ($reason). Run: $Ref in namespace $TektonNs. Logs are above; 'kubectl describe $Ref -n $TektonNs' has the rest."
            exit 1
        }
        $elapsed = [int]((Get-Date) - $started).TotalSeconds
        if ($elapsed -gt $TektonTimeout) {
            Show-TektonLogs $Ref
            # Do not leave a build holding memory the four environments need.
            & $KubectlExe delete $Ref -n $TektonNs --wait=false | Out-Null
            Write-Error "$What did not finish within ${TektonTimeout}s and was cancelled. Raise CICD_TEKTON_TIMEOUT if the build is simply slow."
            exit 1
        }
        if (((Get-Date) - $lastNote).TotalSeconds -ge 30) {
            $lastNote = Get-Date
            $shown = if ($reason) { $reason } else { "Pending" }
            Write-Host "  ... $What still running ($shown, ${elapsed}s)"
        }
        Start-Sleep -Seconds 5
    }
}

# Finished runs keep their pods (and logs) around; keep the newest few per project.
function Remove-OldTektonRuns([string]$Project, [string]$Kind, [string]$RunLabel) {
    $names = @(& $KubectlExe get $Kind -n $TektonNs -l "factory.dev/project=$Project,factory.dev/run=$RunLabel" --sort-by=.metadata.creationTimestamp -o name)
    if ($LASTEXITCODE -ne 0 -or $names.Count -le $TektonKeepRuns) { return }
    foreach ($old in $names[0..($names.Count - $TektonKeepRuns - 1)]) {
        & $KubectlExe delete $old -n $TektonNs --wait=false | Out-Null
    }
}

function Get-TektonWorkspaceYaml {
    return @"
  workspaces:
    - name: source
      persistentVolumeClaim:
        claimName: factory-source
      subPath: src
"@
}

function Build-WithTekton([string]$Project, [string]$Tag) {
    Assert-TektonSafe "Project" $Project
    Assert-TektonSafe "Tag" $Tag
    Ensure-TektonObjects
    Sync-TektonSource $Project
    $run = Start-TektonRun @"
apiVersion: tekton.dev/v1
kind: TaskRun
metadata:
  generateName: build-$Project-
  namespace: $TektonNs
  labels:
    factory.dev/project: "$Project"
    factory.dev/run: build
spec:
  serviceAccountName: factory-pipeline
  timeout: "${TektonTimeout}s"
  taskRef:
    name: factory-build
  params:
    - name: project
      value: "$Project"
    - name: tag
      value: "$Tag"
$(Get-TektonWorkspaceYaml)
"@
    Write-Host "Building ${Project}:${Tag} in-cluster ($run)..."
    Wait-TektonRun $run "Build of ${Project}:${Tag}"
    Remove-OldTektonRuns $Project "taskrun" "build"
    Write-Host "OK - image ${RegistryPull}/${Project}:${Tag} built in-cluster and pushed to the cluster registry ($run)"
}

# Deploy (or promote - same thing, an existing tag into an env) through the
# factory-promote Pipeline: apply + rollout + in-cluster smoke.
function Deploy-WithTekton([string]$Project, [string]$EnvName, [string]$Tag, [string]$Image) {
    Assert-TektonSafe "Project" $Project
    Assert-TektonSafe "Tag" $Tag
    Ensure-TektonObjects
    Sync-TektonSource $Project
    $repo = (Split-ImageRef $Image)[0]
    $imageRepo = if ($repo -ne $Project) { $repo } else { "" }
    $run = Start-TektonRun @"
apiVersion: tekton.dev/v1
kind: PipelineRun
metadata:
  generateName: deploy-$Project-$EnvName-
  namespace: $TektonNs
  labels:
    factory.dev/project: "$Project"
    factory.dev/run: deploy
spec:
  pipelineRef:
    name: factory-promote
  taskRunTemplate:
    serviceAccountName: factory-pipeline
  timeouts:
    pipeline: "${TektonTimeout}s"
  params:
    - name: project
      value: "$Project"
    - name: env
      value: "$EnvName"
    - name: tag
      value: "$Tag"
    - name: posthogKey
      value: "$(Get-PostHogKeyFor $EnvName)"
    - name: imageRepo
      value: "$imageRepo"
$(Get-TektonWorkspaceYaml)
"@
    Write-Host "Deploying ${Project}:${Tag} to $EnvName through Tekton ($run)..."
    Wait-TektonRun $run "Deploy of ${Project}:${Tag} to $EnvName"
    Remove-OldTektonRuns $Project "pipelinerun" "deploy"
    Write-Host "OK - deployed ${Project}:${Tag} to namespace $(Get-EnvNamespace $Project $EnvName) (rollout complete, in-cluster smoke passed; $run)"
}

# Deploy on the selected engine. Legacy single-namespace manifests (no __NS__)
# always use the host path: the Pipeline only knows <project>-<env> namespaces.
function Invoke-Deploy([string]$Project, [string]$EnvName, [string]$Tag, [string]$FromEnv) {
    $k8sDir = Join-Path (Get-ProjectDir $Project) "deploy\k8s"
    if (-not (Test-Path $k8sDir)) { Write-Error "No manifests at $k8sDir"; exit 1 }
    $multiEnv = [bool](Get-ChildItem $k8sDir -Filter *.yaml | Select-String -Pattern "__NS__" -List)
    $engine = if ($multiEnv) { Get-Engine } else { "docker" }
    Ensure-Cluster
    $image = Resolve-DeployImage $Project $Tag $FromEnv
    if ($engine -eq "tekton") {
        Deploy-WithTekton $Project $EnvName $Tag $image
    } else {
        Deploy-ToEnv $Project $EnvName $Tag $image
    }
    # The environment's fixed address (decision 0005), once the gateway's ingress controller is
    # installed. Never a reason to fail a deploy that already succeeded.
    if ($multiEnv -and (Test-IngressInstalled)) {
        $u = $null
        try { $u = Expose-Env $Project $EnvName } catch {}
        if ($u) { Write-Host "Address: $u" } else { Write-Host "WARN - could not add the $EnvName address; open it with: cicd.ps1 open $Project $EnvName" }
    }
}

# --- environment access (docs/decisions/0005-environment-links-in-the-console.md) ----
# A: direct tunnels, one per environment, recorded in output/<project>/.factory/access.json.
# B: one shared gateway (a port-forward to minikube's ingress controller) plus an Ingress per
#    environment, giving fixed addresses http://<env>.<project>.localhost:<GatewayPort>.
# Browsers send *.localhost to this machine; Windows itself does not resolve it, so the checks
# here talk to 127.0.0.1 and send the host name as the Host header.
$GatewayPort = if ($env:CICD_GATEWAY_PORT) { [int]$env:CICD_GATEWAY_PORT } else { 8088 }
$GatewayFile = Join-Path $FactoryRoot "output\.gateway.json"
$IngressNs   = "ingress-nginx"
$IngressDep  = "ingress-nginx-controller"
# The node's memory limits are already overcommitted; the controller gets a hard cap (CLAUDE.md).
$IngressRequests = "cpu=100m,memory=90Mi"
$IngressLimits   = "cpu=250m,memory=256Mi"

function Test-PortListening([int]$Port) {
    return [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
}

function Get-FreePort {
    for ($i = 0; $i -lt 50; $i++) {
        $p = Get-Random -Minimum 20000 -Maximum 40000
        if (-not (Test-PortListening $p)) { return $p }
    }
    Write-Error "No free local port found."; exit 1
}

# GET http://127.0.0.1:<port><path> with an optional Host header. Returns @(status, body), or
# @(0, "") when nothing answers. A 4xx/5xx still returns its status and body.
function Invoke-LocalGet([int]$Port, [string]$Path, [string]$HostName) {
    $res = $null
    try {
        $req = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:$Port$Path")
        if ($HostName) { $req.Host = $HostName }
        $req.Timeout = 3000
        $req.AllowAutoRedirect = $false
        $res = $req.GetResponse()
    } catch [System.Net.WebException] {
        $res = $_.Exception.Response
    } catch {
        return @(0, "")
    }
    if (-not $res) { return @(0, "") }
    try {
        $body = (New-Object System.IO.StreamReader($res.GetResponseStream())).ReadToEnd()
        return @([int]$res.StatusCode, $body)
    } finally { $res.Close() }
}

# The same bar as `smoke`: a 200 whose body is the health document, never an HTML page.
function Test-HealthDoc([int]$Port, [string]$HostName) {
    $r = Invoke-LocalGet $Port "/health" $HostName
    return ($r[0] -eq 200 -and $r[1] -notmatch '(?i)<!doctype|<html' -and $r[1] -match '(?i)status')
}

# The gateway answers an unknown host with the ingress controller's own 404 page.
function Test-GatewayAnswers([int]$Port) {
    $r = Invoke-LocalGet $Port "/" "factory-gateway-probe.localhost"
    return ($r[0] -eq 404 -and $r[1] -match 'nginx')
}

# Start kubectl hidden and detached. Win32_Process.Create puts it outside the caller's job
# object, so the tunnel outlives the process that asked for it (the console, a terminal).
function Start-DetachedKubectl([string[]]$KubectlArgs) {
    $cmd = '"' + $KubectlExe + '" ' + (($KubectlArgs | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join ' ')
    $startup = New-CimInstance -CimClass (Get-CimClass Win32_ProcessStartup) -Property @{ ShowWindow = [uint16]0 } -ClientOnly
    $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd; CurrentDirectory = $FactoryRoot; ProcessStartupInformation = $startup }
    if ($r.ReturnValue -ne 0) { Write-Error "Starting kubectl failed (Win32_Process.Create returned $($r.ReturnValue))."; exit 1 }
    $p = Get-Process -Id ([int]$r.ProcessId) -ErrorAction SilentlyContinue
    $started = if ($p) { $p.StartTime.ToUniversalTime().ToString("o") } else { (Get-Date).ToUniversalTime().ToString("o") }
    return [ordered]@{ pid = [int]$r.ProcessId; started = $started }
}

# A recorded tunnel is ours only if that pid is still kubectl AND started when we recorded it,
# so a reused pid or someone else's kubectl is never stopped.
function Test-OurKubectl($Rec) {
    if (-not $Rec -or -not $Rec.pid) { return $false }
    $p = Get-Process -Id ([int]$Rec.pid) -ErrorAction SilentlyContinue
    if (-not $p -or $p.ProcessName -ne "kubectl") { return $false }
    try {
        return ([Math]::Abs(($p.StartTime.ToUniversalTime() - ([datetime]::Parse($Rec.started)).ToUniversalTime()).TotalSeconds) -lt 5)
    } catch { return $false }
}

function Stop-Recorded($Rec) {
    if (Test-OurKubectl $Rec) { Stop-Process -Id ([int]$Rec.pid) -Force -ErrorAction SilentlyContinue; return $true }
    return $false
}

function Get-AccessFile([string]$Project) {
    return Join-Path (Get-ProjectDir $Project) ".factory\access.json"
}

function Read-Access([string]$Project) {
    $h = @{}
    $f = Get-AccessFile $Project
    if (Test-Path $f) {
        try {
            $o = Get-Content $f -Raw | ConvertFrom-Json
            foreach ($p in $o.PSObject.Properties) { $h[$p.Name] = $p.Value }
        } catch {}
    }
    return $h
}

function Write-Access([string]$Project, $Access) {
    $f = Get-AccessFile $Project
    if ($Access.Count -eq 0) { Remove-Item $f -ErrorAction SilentlyContinue; return }
    New-Item -ItemType Directory -Force (Split-Path $f) | Out-Null
    [System.IO.File]::WriteAllText($f, ($Access | ConvertTo-Json -Depth 4))
}

function Read-Gateway {
    if (Test-Path $GatewayFile) { try { return (Get-Content $GatewayFile -Raw | ConvertFrom-Json) } catch {} }
    return $null
}

function Test-IngressInstalled {
    $c = & $KubectlExe get ingressclass nginx --ignore-not-found -o name
    return ($LASTEXITCODE -eq 0 -and [bool]$c)
}

# minikube re-applies its add-ons' own manifests on every start, which drops the limit; this
# puts it back (called by `start` and `gateway start`).
function Ensure-IngressLimits {
    $dep = & $KubectlExe get deployment $IngressDep -n $IngressNs --ignore-not-found -o name
    if (-not $dep) { return }
    $lim = & $KubectlExe get deployment $IngressDep -n $IngressNs -o "jsonpath={.spec.template.spec.containers[0].resources.limits.memory}"
    if ("$lim" -eq "256Mi") { return }
    & $KubectlExe set resources "deployment/$IngressDep" -n $IngressNs "--requests=$IngressRequests" "--limits=$IngressLimits" | Out-Null
    if ($LASTEXITCODE -ne 0) { Write-Error "Limiting the ingress controller failed (exit $LASTEXITCODE)."; exit 1 }
    & $KubectlExe rollout status "deployment/$IngressDep" -n $IngressNs --timeout=180s | Out-Null
    if ($LASTEXITCODE -ne 0) { Write-Error "The ingress controller did not roll out after limiting it."; exit 1 }
    Write-Host "NOTE - limited the ingress controller to $IngressLimits."
}

function Ensure-IngressController {
    $dep = & $KubectlExe get deployment $IngressDep -n $IngressNs --ignore-not-found -o name
    if (-not $dep) {
        Write-Host "Enabling minikube's ingress add-on (first time only)..."
        & $MinikubeExe -p $MinikubeProfile addons enable ingress
        if ($LASTEXITCODE -ne 0) { Write-Error "minikube addons enable ingress failed (exit $LASTEXITCODE)."; exit 1 }
    }
    Ensure-IngressLimits
    & $KubectlExe rollout status "deployment/$IngressDep" -n $IngressNs --timeout=180s | Out-Null
    if ($LASTEXITCODE -ne 0) { Write-Error "The ingress controller is not ready."; exit 1 }
}

# Apply the environment's Ingress. Returns its fixed address, or $null when the environment has
# no service (not deployed) or the apply failed.
function Expose-Env([string]$Project, [string]$EnvName) {
    $ns = Get-EnvNamespace $Project $EnvName
    $svcPort = & $KubectlExe get svc $Project -n $ns --ignore-not-found -o "jsonpath={.spec.ports[0].port}"
    if ($LASTEXITCODE -ne 0 -or -not $svcPort) { return $null }
    $hostName = "$EnvName.$Project.localhost"
    $yaml = @"
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: $Project-gateway
  namespace: $ns
  labels:
    app: $Project
    factory-managed-by: cicd-gateway
  annotations:
    nginx.ingress.kubernetes.io/proxy-body-size: "16m"
spec:
  ingressClassName: nginx
  rules:
    - host: $hostName
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: $Project
                port:
                  number: $svcPort
"@
    $yaml | & $KubectlExe apply -f - | Out-Null
    if ($LASTEXITCODE -ne 0) { return $null }
    # The controller takes a few seconds to load a new Ingress; when the gateway is up, wait for
    # the address to answer so a link is not handed out while it still returns 404.
    if (Test-GatewayAnswers $GatewayPort) {
        for ($i = 0; $i -lt 30 -and -not (Test-HealthDoc $GatewayPort $hostName); $i++) { Start-Sleep -Milliseconds 500 }
    }
    return "http://${hostName}:$GatewayPort"
}

# --- command dispatch ------------------------------------------------
switch ($Command.ToLower()) {

    "test" {
        $ready = $true

        if ($DockerExe) {
            $v = & $DockerExe --version
            Write-Host "OK - docker found ($("$v".Trim()))"
            if (Test-DockerDaemon) {
                Write-Host "OK - docker daemon running"
            } else {
                Write-Host "NOT RUNNING - docker daemon (start Docker Desktop and retry)"
                $ready = $false
            }
        } else {
            Write-Host "MISSING - docker (install Docker Desktop, see .claude/cicd/README.md)"
            $ready = $false
        }

        if ($MinikubeExe) {
            $v = & $MinikubeExe version --short
            Write-Host "OK - minikube found ($("$v".Trim()))"
        } else {
            Write-Host "MISSING - minikube (winget install Kubernetes.minikube)"
            $ready = $false
        }

        if ($KubectlExe) {
            $v = & $KubectlExe version --client --output=yaml | Select-String "gitVersion" | Select-Object -First 1
            Write-Host "OK - kubectl found ($("$v".Trim() -replace 'gitVersion:\s*',''))"
        } else {
            Write-Host "MISSING - kubectl (winget install Kubernetes.kubectl)"
            $ready = $false
        }

        if ($MinikubeExe) {
            if (Test-ClusterRunning) {
                Write-Host "OK - minikube cluster running (profile: $MinikubeProfile)"
            } else {
                Write-Host "STOPPED - minikube cluster (auto-starts on first deploy, takes 2-5 min)"
            }
        }

        # Which engine build/deploy/promote will use. Informational: the docker
        # engine is always there to fall back to, so this never fails the check.
        if ($CicdEngine -eq "docker") {
            Write-Host "OK - engine: docker (forced by CICD_ENGINE)"
        } elseif (-not $GitBashExe) {
            Write-Host "NOTE - engine: docker (Git Bash not found; the tekton engine needs it to copy sources into the cluster)"
        } elseif (-not (Test-ClusterRunning)) {
            Write-Host "NOTE - engine: decided at first build (cluster is stopped, so Tekton cannot be probed yet)"
        } elseif (Test-TektonAvailable) {
            Write-Host "OK - engine: tekton (Tekton Pipelines + cluster registry found; builds run in-cluster)"
        } else {
            Write-Host "NOTE - engine: docker (Tekton Pipelines or the minikube 'registry' addon is missing; see .claude/cicd/README.md)"
        }

        if (Test-PromCreds) {
            Write-Host "OK - Grafana metrics credentials present"
        } else {
            Write-Host "MISSING - GRAFANA_PROM_URL/GRAFANA_PROM_USER/GRAFANA_PUSH_TOKEN (metrics shipping will be SKIPPED; see .claude/grafana/README.md)"
        }

        if ($ready) {
            Write-Host "OK - CI/CD ready (target: minikube/docker driver)"
        } else {
            Write-Error "CI/CD not ready - fix the MISSING/NOT RUNNING items above (see .claude/cicd/README.md)."
            exit 1
        }
    }

    "start" {
        if (Test-ClusterRunning) {
            Write-Host "OK - cluster already running (profile: $MinikubeProfile)"
        } else {
            Ensure-Cluster
            Write-Host "OK - cluster running (profile: $MinikubeProfile)"
        }
        Ensure-RegistryStorage
        Ensure-IngressLimits
    }

    "build" {
        Assert-Tools
        $project = $Args[0]
        $dir = Get-ProjectDir $project
        $tag = Get-ProjectTag $project $Args[1]
        $dockerfile = Join-Path $dir "deploy\Dockerfile"
        if (-not (Test-Path $dockerfile)) { Write-Error "No Dockerfile at $dockerfile"; exit 1 }

        if ((Get-Engine) -eq "tekton") {
            Build-WithTekton $project $tag
            break
        }

        if (-not (Test-DockerDaemon)) { Write-Error "Docker daemon not running - start Docker Desktop."; exit 1 }

        & $DockerExe build -f $dockerfile -t "${project}:${tag}" $dir
        if ($LASTEXITCODE -ne 0) { Write-Error "docker build failed (exit $LASTEXITCODE)."; exit 1 }

        Ensure-Cluster
        & $MinikubeExe -p $MinikubeProfile image load "${project}:${tag}"
        if ($LASTEXITCODE -ne 0) { Write-Error "minikube image load failed (exit $LASTEXITCODE)."; exit 1 }
        Write-Host "OK - image ${project}:${tag} loaded into minikube"
    }

    "deploy" {
        Assert-Tools
        $project = $Args[0]
        Get-ProjectDir $project | Out-Null
        $envParse = Get-EnvArg $Args[1] "dev"
        $envName = $envParse[0]
        $tagArg = if ($envParse[1]) { $Args[2] } else { $Args[1] }
        $tag = Get-ProjectTag $project $tagArg
        Invoke-Deploy $project $envName $tag
    }

    "promote" {
        Assert-Tools
        $project = $Args[0]
        Get-ProjectDir $project | Out-Null
        $target = if ($Args[1]) { $Args[1].ToLower() } else { "" }
        if (-not ($EnvChain.ContainsKey($target))) {
            Write-Error "promote target must be qa, uat, or prod (dev is deployed, not promoted)."
            exit 1
        }
        $source = $EnvChain[$target]
        # No explicit tag: copy exactly what the previous environment runs.
        $fromEnv = if ($Args[2]) { "" } else { $source }
        $tag = if ($Args[2]) { $Args[2] } else { Get-RunningTag $project $source }
        Write-Host "Promoting ${project}:${tag} from $source to $target (no rebuild)..."
        Invoke-Deploy $project $target $tag $fromEnv
        Write-Host "OK - promoted ${project}:${tag} -> $target"
    }

    "smoke" {
        Assert-Tools
        $project = $Args[0]
        Get-ProjectDir $project | Out-Null
        $envParse = Get-EnvArg $Args[1] ""
        $smokeNs = if ($envParse[0]) { Get-EnvNamespace $project $envParse[0] } else { $project }
        # legacy fallback: if the env namespace does not exist but the bare one does
        & $KubectlExe get namespace $smokeNs *> $null
        if ($LASTEXITCODE -ne 0 -and -not $envParse[0]) { $smokeNs = $project }

        $svcPort = & $KubectlExe get svc $project -n $smokeNs -o jsonpath='{.spec.ports[0].port}'
        if ($LASTEXITCODE -ne 0 -or -not $svcPort) { Write-Error "Cannot read service port for $project in ns $smokeNs."; exit 1 }
        $localPort = Get-Random -Minimum 20000 -Maximum 40000

        $job = Start-Job -ScriptBlock {
            param($kubectl, $svc, $ns, $portMap)
            & $kubectl port-forward "svc/$svc" -n $ns $portMap --address 127.0.0.1
        } -ArgumentList $KubectlExe, $project, $smokeNs, "${localPort}:${svcPort}"

        try {
            $healthOk = $false
            $healthBody = ""
            for ($i = 0; $i -lt 30; $i++) {
                Start-Sleep -Milliseconds 500
                try {
                    # A 200 alone proves NOTHING. An app that redirects unauthenticated
                    # requests to a login PAGE still ends in 200 once the redirect is
                    # followed, and a k8s httpGet probe treats any 2xx/3xx as healthy - so a
                    # status-only check reports a broken deployment as healthy. Require the
                    # BODY to be the health document, and reject HTML outright: HTML here
                    # means a login or error page, never a health response.
                    $r = Invoke-WebRequest -Uri "http://127.0.0.1:$localPort/health" -UseBasicParsing -TimeoutSec 3 -MaximumRedirection 0
                    $healthBody = "$($r.Content)"
                    if ($r.StatusCode -eq 200 -and $healthBody -notmatch '(?i)<!doctype|<html' -and $healthBody -match '(?i)status') {
                        $healthOk = $true; break
                    }
                } catch {}
            }
            if (-not $healthOk) {
                $hint = ""
                if ($healthBody) { $hint = " Last body seen: " + $healthBody.Substring(0, [Math]::Min(140, $healthBody.Length)) }
                Write-Error "/health did not return a valid health document within 15s (port-forward $localPort -> $svcPort). Expected a JSON health payload; got HTML, a redirect, or nothing. An auth redirect to a login page is the usual cause - exempt /health from auth.$hint"
                exit 1
            }

            $metricsOk = $false
            try {
                $m = Invoke-WebRequest -Uri "http://127.0.0.1:$localPort/metrics" -UseBasicParsing -TimeoutSec 5
                if ($m.Content -match "http_requests_total") { $metricsOk = $true }
            } catch {}
            if (-not $metricsOk) { Write-Error "/metrics missing or lacks http_requests_total."; exit 1 }

            Write-Host "OK - /health 200, /metrics contains http_requests_total"
        }
        finally {
            Stop-Job $job -ErrorAction SilentlyContinue
            Remove-Job $job -Force -ErrorAction SilentlyContinue
        }
    }

    "status" {
        Assert-Tools
        $project = $Args[0]
        if (-not $project) { Write-Error "Project name required."; exit 1 }
        $envParse = Get-EnvArg $Args[1] ""
        $ns = if ($envParse[0]) { Get-EnvNamespace $project $envParse[0] } else { $project }
        & $KubectlExe get deploy,pods,svc -n $ns
        if ($LASTEXITCODE -ne 0) { Write-Error "kubectl get failed (namespace missing?)."; exit 1 }
    }

    "url" {
        $project = $Args[0]
        if (-not $project) { Write-Error "Project name required."; exit 1 }
        $envParse = Get-EnvArg $Args[1] ""
        $ns = if ($envParse[0]) { Get-EnvNamespace $project $envParse[0] } else { $project }
        Write-Host "Run this in a window that stays open (docker driver needs a live tunnel):"
        Write-Host "  minikube service $project -n $ns --url"
        Write-Host "Or port-forward:"
        Write-Host "  kubectl port-forward svc/$project -n $ns 8080:80"
    }

    "open" {
        # Direct tunnel to one environment (option A of decision 0005). Reuses a recorded tunnel
        # only after /health answers through it.
        Assert-Tools
        $project = $Args[0]
        Get-ProjectDir $project | Out-Null
        $envName = if ($Args[1]) { $Args[1].ToLower() } else { "" }
        if ($KnownEnvs -notcontains $envName) { Write-Error "open needs an environment: dev, qa, uat or prod."; exit 1 }
        $ns = Get-EnvNamespace $project $envName
        $access = Read-Access $project
        $rec = $access[$envName]
        if ($rec -and (Test-OurKubectl $rec) -and (Test-HealthDoc ([int]$rec.port) "")) {
            Write-Host "REUSED $envName (pid $($rec.pid))"
            Write-Host "URL http://127.0.0.1:$($rec.port)"
            break
        }
        if ($rec) {
            Stop-Recorded $rec | Out-Null
            $access.Remove($envName)
            Write-Access $project $access
        }
        # One kubectl read answers both questions; a separate minikube status check proved flaky.
        $svcPort = & $KubectlExe get svc $project -n $ns --ignore-not-found -o "jsonpath={.spec.ports[0].port}"
        if ($LASTEXITCODE -ne 0) { Write-Error "Cannot reach the cluster. Is it running? (cicd.ps1 start)"; exit 1 }
        if (-not $svcPort) { Write-Error "$project is not deployed to $envName (no service $project in namespace $ns)."; exit 1 }
        $port = Get-FreePort
        $proc = Start-DetachedKubectl @("port-forward", "-n", $ns, "svc/$project", "${port}:$svcPort", "--address", "127.0.0.1")
        $ok = $false
        for ($i = 0; $i -lt 30; $i++) {
            Start-Sleep -Milliseconds 500
            if (Test-HealthDoc $port "") { $ok = $true; break }
        }
        if (-not $ok) {
            Stop-Recorded $proc | Out-Null
            Write-Error "Started a tunnel to $envName on port $port, but /health did not answer within 15s. Check: cicd.ps1 status $project $envName"
            exit 1
        }
        $access[$envName] = [ordered]@{ port = $port; pid = $proc.pid; started = $proc.started }
        Write-Access $project $access
        Write-Host "STARTED $envName (pid $($proc.pid))"
        Write-Host "URL http://127.0.0.1:$port"
    }

    "close" {
        # Stop the direct tunnels `open` recorded for a project (all, or one environment).
        $project = $Args[0]
        Get-ProjectDir $project | Out-Null
        $only = if ($Args[1]) { $Args[1].ToLower() } else { "" }
        $access = Read-Access $project
        foreach ($e in @($access.Keys)) {
            if ($only -and $e -ne $only) { continue }
            $rec = $access[$e]
            if (Stop-Recorded $rec) { Write-Host "CLOSED $e (port $($rec.port))" } else { Write-Host "GONE $e (was no longer running)" }
            $access.Remove($e)
        }
        Write-Access $project $access
        Write-Host "OK - direct tunnels closed"
    }

    "gateway" {
        # The shared gateway (option B of decision 0005): one port-forward to the ingress controller
        # serves http://<env>.<project>.localhost:<port> for every project.
        Assert-Tools
        $action = if ($Args[0]) { $Args[0].ToLower() } else { "status" }
        $gw = Read-Gateway
        if ($action -eq "status") {
            if (Test-GatewayAnswers $GatewayPort) { Write-Host "UP $GatewayPort" } else { Write-Host "DOWN" }
        } elseif ($action -eq "stop") {
            if ($gw -and (Stop-Recorded $gw)) { Write-Host "STOPPED (port $($gw.port))" } else { Write-Host "NOT RUNNING - no gateway this client started is running" }
            Remove-Item $GatewayFile -ErrorAction SilentlyContinue
        } elseif ($action -eq "start") {
            Ensure-Cluster
            Ensure-IngressController
            if (Test-GatewayAnswers $GatewayPort) {
                Write-Host "UP $GatewayPort (already running)"
                break
            }
            if ($gw) { Stop-Recorded $gw | Out-Null; Remove-Item $GatewayFile -ErrorAction SilentlyContinue }
            if (Test-PortListening $GatewayPort) {
                Write-Error "Port $GatewayPort is held by another program, so the gateway cannot start. Free it, or set CICD_GATEWAY_PORT."
                exit 1
            }
            $proc = Start-DetachedKubectl @("port-forward", "-n", $IngressNs, "svc/$IngressDep", "${GatewayPort}:80", "--address", "127.0.0.1")
            $ok = $false
            for ($i = 0; $i -lt 30; $i++) {
                Start-Sleep -Milliseconds 500
                if (Test-GatewayAnswers $GatewayPort) { $ok = $true; break }
            }
            if (-not $ok) {
                Stop-Recorded $proc | Out-Null
                Write-Error "Started the gateway on port $GatewayPort, but the ingress controller did not answer within 15s."
                exit 1
            }
            New-Item -ItemType Directory -Force (Split-Path $GatewayFile) | Out-Null
            [System.IO.File]::WriteAllText($GatewayFile, ([ordered]@{ port = $GatewayPort; pid = $proc.pid; started = $proc.started } | ConvertTo-Json))
            Write-Host "UP $GatewayPort (pid $($proc.pid))"
        } else {
            Write-Error "gateway takes start, status or stop."
            exit 1
        }
    }

    "expose" {
        # Give a project's environments their fixed addresses (all deployed ones, or one).
        Assert-Tools
        $project = $Args[0]
        Get-ProjectDir $project | Out-Null
        $only = if ($Args[1]) { $Args[1].ToLower() } else { "" }
        if ($only -and $KnownEnvs -notcontains $only) { Write-Error "Unknown environment: $only"; exit 1 }
        if (-not (Test-IngressInstalled)) { Write-Error "The gateway is not installed. Run: cicd.ps1 gateway start"; exit 1 }
        foreach ($e in $KnownEnvs) {
            if ($only -and $e -ne $only) { continue }
            $u = Expose-Env $project $e
            if ($u) { Write-Host "URL $e $u" } else { Write-Host "SKIP $e (not deployed)" }
        }
    }

    "undeploy" {
        Assert-Tools
        $project = $Args[0]
        if (-not $project) { Write-Error "Project name required."; exit 1 }
        $envParse = Get-EnvArg $Args[1] ""
        $ns = if ($envParse[0]) { Get-EnvNamespace $project $envParse[0] } else { $project }
        & $KubectlExe delete namespace $ns --ignore-not-found
        if ($LASTEXITCODE -ne 0) { Write-Error "kubectl delete namespace failed (exit $LASTEXITCODE)."; exit 1 }
        Write-Host "OK - namespace $ns removed"
    }

    "monitor" {
        if (-not (Test-PromCreds)) {
            Write-Host "SKIPPED - metrics credentials not configured (GRAFANA_PROM_URL/GRAFANA_PROM_USER/GRAFANA_PUSH_TOKEN in .claude/grafana/config.local.ps1). Deploys still work; see .claude/grafana/README.md."
            exit 0
        }
        Assert-Tools
        Ensure-Cluster

        $rbac = Join-Path $PSScriptRoot "k8s\alloy-rbac.yaml"
        & $KubectlExe apply -f $rbac
        if ($LASTEXITCODE -ne 0) { Write-Error "Alloy RBAC apply failed."; exit 1 }

        # ConfigMap from the river file (dry-run render, then apply - idempotent)
        $river = Join-Path $PSScriptRoot "k8s\alloy-config.river"
        $cmYaml = & $KubectlExe create configmap alloy-config -n $MonitorNs "--from-file=config.alloy=$river" --dry-run=client -o yaml
        if ($LASTEXITCODE -ne 0) { Write-Error "ConfigMap render failed."; exit 1 }
        Invoke-KubectlStdin ($cmYaml -join "`n")

        # Secret built in-memory and piped via stdin - values never touch a
        # command line or the filesystem.
        $secretYaml = @"
apiVersion: v1
kind: Secret
metadata:
  name: grafana-cloud-metrics
  namespace: $MonitorNs
type: Opaque
stringData:
  GRAFANA_PROM_URL: "$($env:GRAFANA_PROM_URL)"
  GRAFANA_PROM_USER: "$($env:GRAFANA_PROM_USER)"
  GRAFANA_PUSH_TOKEN: "$($env:GRAFANA_PUSH_TOKEN)"
"@
        Invoke-KubectlStdin $secretYaml

        $deployment = Join-Path $PSScriptRoot "k8s\alloy-deployment.yaml"
        & $KubectlExe apply -f $deployment
        if ($LASTEXITCODE -ne 0) { Write-Error "Alloy deployment apply failed."; exit 1 }

        # restart so config/secret changes take effect, then wait
        & $KubectlExe rollout restart deployment/alloy -n $MonitorNs
        if ($LASTEXITCODE -ne 0) { Write-Error "Alloy rollout restart failed."; exit 1 }
        & $KubectlExe rollout status deployment/alloy -n $MonitorNs --timeout=120s
        if ($LASTEXITCODE -ne 0) { Write-Error "Alloy rollout did not become ready."; exit 1 }

        Write-Host "OK - cluster monitoring (Alloy) shipping to Grafana Cloud"
    }

    "flags" {
        # Shared Unleash feature-flag server for all factory projects.
        # Idempotent: apply + wait. Tokens are bootstrapped by the manifest
        # (local-only cluster - see k8s/unleash.yaml).
        Assert-Tools
        Ensure-Cluster

        $manifest = Join-Path $PSScriptRoot "k8s\unleash.yaml"
        & $KubectlExe apply -f $manifest
        if ($LASTEXITCODE -ne 0) { Write-Error "Unleash manifest apply failed."; exit 1 }

        # Live flag-state metrics exporter (scraped by Alloy - see alloy-config.river)
        $exporter = Join-Path $PSScriptRoot "k8s\unleash-exporter.yaml"
        & $KubectlExe apply -f $exporter
        if ($LASTEXITCODE -ne 0) { Write-Error "Unleash exporter manifest apply failed."; exit 1 }

        & $KubectlExe rollout status deployment/unleash-db -n factory-flags --timeout=300s
        if ($LASTEXITCODE -ne 0) { Write-Error "Unleash database rollout did not become ready."; exit 1 }
        & $KubectlExe rollout status deployment/unleash -n factory-flags --timeout=300s
        if ($LASTEXITCODE -ne 0) { Write-Error "Unleash rollout did not become ready."; exit 1 }
        & $KubectlExe rollout status deployment/unleash-flags-exporter -n factory-flags --timeout=180s
        if ($LASTEXITCODE -ne 0) { Write-Error "Unleash flags exporter rollout did not become ready."; exit 1 }

        Write-Host "OK - Unleash ready"
        Write-Host "Host URL        : http://127.0.0.1:30242  (unleash.ps1 auto-starts the kubectl port-forward tunnel;"
        Write-Host "                  the minikube docker driver's node IP is not host-routable on Windows)"
        Write-Host "In-cluster URL  : http://unleash.factory-flags.svc.cluster.local:4242/api"
        Write-Host "UI login        : admin / unleash4all"
        Write-Host "Put in .claude/unleash/config.local.ps1:"
        Write-Host "  `$env:UNLEASH_URL = `"http://127.0.0.1:30242`""
        Write-Host "  `$env:UNLEASH_ADMIN_TOKEN = `"*:*.factory-admin-token`""
        Write-Host "http://127.0.0.1:30242"
    }

    default {
        Write-Error "Unknown command '$Command'. Commands: test, start, build, deploy, promote, smoke, status, url, undeploy, monitor, flags. See .claude/cicd/README.md."
        exit 1
    }
}
