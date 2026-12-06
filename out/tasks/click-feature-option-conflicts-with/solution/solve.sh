#!/bin/bash
# Oracle: applies the reference implementation (written by Forgeline's developer agent) to the repository.
set -euo pipefail
cd /app
git apply --whitespace=nowarn /solution/solution.patch
echo "reference solution applied"
