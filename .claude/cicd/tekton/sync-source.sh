#!/usr/bin/env bash
# Copies a project's working tree into the Tekton source workspace PVC.
#
# Streams a tar over stdin instead of using `kubectl cp`. That is deliberate:
# `kubectl cp` parses the first colon as the pod separator, so a Windows path
# (C:\...) is rejected outright, and PowerShell's Push-Location does not change
# the process working directory that kubectl inherits - so relative paths break
# too. Streaming sidesteps both, needs no temp file, and is one command.
#
# MSYS_NO_PATHCONV=1 stops Git Bash rewriting /workspace/src into
# C:/Program Files/Git/workspace/src.
#
# We copy the WORKING TREE rather than git-cloning so builds match what is on
# disk (matching how cicd.ps1 has always behaved), and no Bitbucket credential
# ever has to enter the cluster.
set -euo pipefail
export MSYS_NO_PATHCONV=1

PROJECT_DIR="${1:?usage: sync-source.sh <project-dir> [namespace] [pod]}"
NS="${2:-factory-cicd}"
POD="${3:-factory-source-sync}"

if ! kubectl get pod "$POD" -n "$NS" >/dev/null 2>&1; then
  kubectl apply -f - <<EOF >/dev/null
apiVersion: v1
kind: Pod
metadata:
  name: $POD
  namespace: $NS
spec:
  containers:
    - name: sync
      image: alpine:3.20
      command: ["sh", "-c", "sleep infinity"]
      volumeMounts:
        - name: source
          mountPath: /workspace
  volumes:
    - name: source
      persistentVolumeClaim:
        claimName: factory-source
EOF
fi
kubectl wait --for=condition=Ready "pod/$POD" -n "$NS" --timeout=120s >/dev/null

# Start clean: a file deleted on the host must not linger in the workspace and
# get silently baked into the next image.
kubectl exec -n "$NS" "$POD" -- sh -c "rm -rf /workspace/src && mkdir -p /workspace/src"

# node_modules/.next are rebuilt from the lockfile by the Dockerfile itself, so
# shipping them would only slow the copy.
cd "$PROJECT_DIR"
tar -cf - \
  --exclude=node_modules --exclude=.next --exclude=.git \
  --exclude=coverage --exclude=tests/e2e/node_modules \
  --exclude=tests/e2e/playwright-report --exclude=tests/e2e/test-results \
  . | kubectl exec -i -n "$NS" "$POD" -- tar -xf - -C /workspace/src

COUNT=$(kubectl exec -n "$NS" "$POD" -- sh -c "find /workspace/src -type f | wc -l" | tr -d '[:space:]')
echo "OK - synced $COUNT files into the Tekton source workspace"
