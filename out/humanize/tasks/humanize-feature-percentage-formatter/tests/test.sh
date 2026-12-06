#!/bin/bash
# Verifier for a Forgeline task on python-humanize/humanize.
# 1. Restores the repository's own tests to the base commit (a solver may have edited them).
# 2. Adds the hidden feature tests.
# 3. Runs the whole suite with the repository's own runner (pytest), offline.
# 4. grade.py turns the results into the reward:
#      any PASS_TO_PASS (regression) test fails -> 0.0
#      otherwise -> share of FAIL_TO_PASS (feature) tests that pass (1.0 when all pass)
set -u
mkdir -p /logs/verifier
cd /app
git checkout -q a95004512dde4e8f0269946bb4af754382347441 -- tests
cp /tests/feature/*.py tests/
python -m pytest -p no:cacheprovider -q --continue-on-collection-errors -o junit_family=xunit1 \
  --junitxml=/logs/verifier/junit.xml > /logs/verifier/pytest.log 2>&1
echo "pytest exit code: $?"
tail -n 5 /logs/verifier/pytest.log
python /tests/grade.py /logs/verifier/junit.xml /tests/fail_to_pass.json /tests/pass_to_pass.json /logs/verifier/reward.txt
exit 0
