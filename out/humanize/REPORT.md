# Forgeline Task Factory - Evidence Report

Repository **python-humanize/humanize** at release `4.17.0`, commit `a95004512dde4e8f0269946bb4af754382347441` (base suite: 762 passed, 0 failed, 146 skipped). Upstream main checked at `8faaddc54607624e0acf3bce59f85b400969db24`.

Generated 2026-12-06 19:58. Valid tasks: **1** of 2 built, from 2 proposed candidates.

| Task | Feature | Area | Interaction | F2P | P2P | Gate | nop | oracle | Mutants killed | Review | Cost |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `humanize-feature-parse-naturalsize` | parse_size: turn a human-readable file size back into a byte count | filesize parsing (reverse of naturalsize) | new function | 66 | 763 | invalid | - | - | -/- | CHANGES_REQUESTED | $1.818 |
| `humanize-feature-percentage-formatter` | percentage: format a ratio as a friendly percentage | number formatting | new function | 36 | 763 | valid | 0.0 | 1.0 | 15/15 | CHANGES_REQUESTED | $1.101 |

Expected: nop = 0.0 (feature tests fail, regression tests pass), oracle = 1.0.

## Rejected or failed

- `parse-naturalsize`: invalid - run 1: feature tests failing with the solution: ['tests/test_feature_parse_naturalsize.py::test_ac20_locale_independent']; run 2: feature tests failing with the solution: ['tests/test_feature_parse_naturalsize.py::test_ac20_locale_independent']; run 3: feature tests failing with the solution: ['tests/test_feature_parse_naturalsize.py::test_ac20_locale_independent']; instruction contains solution lines: ['byte, with halves rounded away from zero.', 'Traceback (most recent call last):']

## Candidates not selected

