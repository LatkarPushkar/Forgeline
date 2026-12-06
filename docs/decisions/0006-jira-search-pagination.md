# 0006 — Jira searches read only the first 100 issues

| | |
|---|---|
| Status | **Accepted: option A** (2026-10-14, by the repo owner); test plan passed 2026-10-14 (see Outcome) |
| Date | 2026-10-14 |
| Affects | `.claude/jira/jira.ps1` (`search`, `estimate`, `link-refs`, `backfill-label`); through them `.claude/jira/rtm.ps1`, the coordinator's board glance, the Human Review gate check, and the Factory Console's board and Work items |
| Found by | the owner, 2026-10-14: "why all human review stories are not visible" (in the console, for `connectorhub`) |

## Context

### What happened

`connectorhub` has 33 stories in **Human Review** in Jira. The console's Work items panel showed
none of them.

Jira's search endpoint, `GET /rest/api/3/search/jql`, returns **at most 100 issues per call**, however
large `maxResults` is, and hands out the rest through a `nextPageToken` until it reports
`isLast: true`. `jira.ps1` makes one call and keeps whatever came back. Nothing warns that more
matched.

Measured on 2026-10-14 with a read-only page walk:

| Project | Issues (incl. sub-tasks) | Pages | What `jira.ps1 search "project = X ORDER BY key ASC"` returns |
|---|---|---|---|
| `connectorhub` (CHUB) | 229 | 100, 100, 29 | the first 100 (CHUB-1 to CHUB-100) |
| `pulse` (PULSE) | 88 | 88 | all of them |

The 33 hidden stories are exactly **CHUB-101 to CHUB-133** (Stories 91 to 123): everything after the
first page. Earlier that day every story the console showed, up to CHUB-100, was authorized through
it, so what remained in Human Review was precisely what the console could not see. `pulse` fits on
one page and is unaffected.

### Every place that reads only one page

| Where | Line | Asks for | Used by |
|---|---|---|---|
| `search` | 753 | `maxResults` = argument, default 200 | the coordinator's **board glance** every wave (`CLAUDE.md`, `coordinator.md`); the **Human Review gate** check that decides what is authorized (SKILL lines 1014–1015); rework and bug checks (SKILL line 1073, filtered JQL); `rtm.ps1` (`search ... 500`); the console's board, Work items and **Your moves** (`search ... 500`) |
| `estimate` | 619 | 500 | the project's token budget, pushed to Grafana (SKILL line 732) |
| `link-refs` (JQL form) | 730 | 200 | refreshing every card's Reference Links as documents are published (SKILL lines 465, 770, 827, 991, 1263) |
| `backfill-label` | 992 | 500 | retro-labelling issues (e.g. `factory-ai-generated`) |

No other client in `.claude/` calls Jira's search directly.

### What this means for runs so far

Only projects with more than 100 issues in a query are affected; today that is `connectorhub`.

- **Console:** CHUB-101 and later were never shown, so Stories 91 to 123 were never offered for
  authorization, and board totals were short.
- **Coordinator:** a project-wide board glance on CHUB lists only CHUB-1 to CHUB-100. Wave 0 so far
  dispatched only the foundation stories (CHUB-11 to 17), all on page 1, so no wrong dispatch is
  known. But a story or **bug** created later gets a high key: it would be invisible to readiness
  checks and to "bugs outrank new development" whenever the query is project-wide.
- **Token estimate and RTM** for CHUB were computed from at most the first 100 issues, so they are
  probably low and incomplete. Not yet measured.
- **Reference Links:** sampled cards past key 100 (CHUB-101, 120, 133, 229) do carry a Reference
  Links block, because issues are stamped when created. Whether later refreshes (`link-refs
  "project=CHUB"`) reached them is not yet verified.

## Options

### A. Page through every search (recommended)

One helper, `Search-Jql($jql, $fields, $max)`, follows `nextPageToken` until Jira reports `isLast`
or `$max` issues have been read, and returns them all. `search`, `estimate`, `link-refs` and
`backfill-label` all use it.

- `search` keeps its optional `maxResults` argument as a **cap**, not a page size. The default
  becomes 1000 (from 200). If the cap cuts the result short, it prints one line,
  `WARNING|more than N issues match; showing the first N`, so a cut is never silent. The parsing
  callers already skip it: the console and `rtm.ps1` both drop lines with fewer than 7 fields, and
  the console also requires a key-shaped first field. The coordinator reads the glance as text and
  sees the warning.
- `estimate`, `link-refs` and `backfill-label` read every match (hard ceiling 5000, with the same
  warning if reached).
- A hard stop after 100 pages guards against a token loop.
- Output format unchanged: the same `KEY|TYPE|STATUS|PRIORITY|PARENT|labels|summary` lines, in the
  same order.

Cost: one extra call per 100 issues (CHUB: 3 calls instead of 1, each under a second).

### B. Raise `maxResults`

Does not work: Jira ignores anything above 100 when fields are requested.

### C. Narrow the queries in the callers

Exclude sub-tasks and Done items from the glance. Fewer issues per query, so the cliff arrives
later, but it is still there, and every caller would have to remember. Worth doing for cost later,
not as the fix.

## Recommendation

**Option A.** It fixes the one shared cause, keeps every caller's output format, and makes any
remaining cut visible.

## Test plan

| # | Test | Pass |
|---|---|---|
| 1 | `search "project = CHUB ORDER BY key ASC"` | 229 lines, the same keys as a read-only page walk |
| 2 | `search ... 150` on CHUB | 150 issue lines plus one `WARNING` line |
| 3 | `pulse` unchanged | output byte-identical to before the change (88 lines) |
| 4 | `estimate` on CHUB | counts every sized item; matches a page-walk count of `size-*` labels |
| 5 | `link-refs` and `backfill-label` past 100 | on a throwaway project with 105 issues (created for the purpose, never on `pulse` or `connectorhub`): every issue gets the block and the label |
| 6 | `rtm.ps1` on CHUB, read-only | its matrix includes stories past CHUB-100 (e.g. Story 91's requirement) |
| 7 | Console on `connectorhub` | Human Review shows 33; Your moves offers them; board totals match Jira |
| 8 | Time | `search` on CHUB finishes well within the console's 45 s timeout |

Results go into "Outcome". If a test fails, the record says so and that part is not merged.

## After the fix (for the owner to decide)

- **CHUB-101 to CHUB-133** (Stories 91 to 123) are waiting in Human Review. Review and authorize them
  as you see fit; the console will show them.
- Re-run the CHUB **token estimate** and republish its **Requirement Traceability Matrix**, which
  were likely computed from the first 100 issues.
- Re-run the CHUB **Reference Links** refresh with the current link registry, so every card has the
  latest links whatever earlier refreshes reached.

None of these happen without the owner's go-ahead.

## Consequences

- Every Jira search the factory and the console make sees the whole project, however large.
- A capped `search` says so instead of silently dropping issues.
- Large projects cost a few more Jira calls per search.

## Rollout

The `jira.ps1` change as a patch in its own pull request with this record linked, applied with the
owner's go-ahead, as with earlier `.claude/` changes. No console change is needed; the console
already asks for up to 500 and will then receive them.

## Outcome

Tested 2026-10-14. The change is `docs/patches/jira-search-pagination.patch` (one helper,
`Search-Jql`, and the four call sites; it is now the only code that calls Jira's search), applied
for the tests. Baselines were taken with the unchanged client first.

| # | Result | Evidence |
|---|---|---|
| 1 | Pass | `search "project = CHUB ORDER BY key ASC"`: 229 lines (was 100); the keys are identical, in the same order, to an independent read-only page walk. 33 are in Human Review |
| 2 | Pass | With a cap of 150: 150 issue lines, then `WARNING|more than 150 issues match; showing the first 150` |
| 3 | Pass | `pulse`: output byte-identical to the baseline (88 lines) |
| 4 | Pass | CHUB `estimate`: was `sized_items=17`, 6,450,000 tokens; now `sized_items=136` (s=128, m=7, xl=1), **50,400,000 tokens**, matching a page-walk count of `size-*` labels exactly |
| 5 | Pass | Throwaway project `FCP` ("fcpaging"), 105 stories created for the purpose: `link-refs "project = FCP"` wrote to 105 issues and `backfill-label` labelled 105; a read-only walk found both on all 105, including FCP-101 to FCP-105 |
| 6 | Pass | `rtm.ps1 CHUB` (local file only, nothing published): was 108 requirements / 100 stories, now **140 requirements / 136 stories**; Story 91 (CHUB-101) appears under FR-4.7. Coverage gaps: 0 both times |
| 7 | Pass | Console on `connectorhub`: 136 items (was 90); Human Review shows 33 (CHUB-101 to CHUB-133, Stories 91 to 123), all offered under Your moves; board columns equal Jira's (To Do 13, Human Review 33, In Development 90 stories) |
| 8 | Pass | Full CHUB search: 2.4 s (3 pages) |

### What the measurements say about `connectorhub`

- Its **token estimate was about 8 times too low**: 6.45 M reported, 50.4 M actual. Any budget
  decision or Grafana burn-up built on the old figure understated the work.
- Its **traceability matrix omitted 32 of 140 requirements** and 36 stories.
- Reference Links: not re-checked card by card; the follow-up below refreshes them all anyway.

The "After the fix" items above are unchanged and still wait for the owner. The `FCP` Jira
project cannot be deleted through `jira.ps1`; the owner can remove it in Jira.
