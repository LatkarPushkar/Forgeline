# Quality Gate — Accessibility (axe-core) + Lighthouse

Verifies the quality promises the requirements make (accessibility, SEO,
performance, web best-practices) instead of trusting that developers followed
the design rules. Rationale and plain-language explainer: the "Why
Accessibility & Lighthouse Audits" page in the Software Factory Confluence
space.

## Two pieces

1. **axe-core in the QA suite** (owned by the qa agent): every slice with
   user-facing pages gets automated accessibility scans via
   `@axe-core/playwright` inside the normal Playwright specs. A violation is a
   failing test — subject to the standard red-test-blocks-promotion rule and
   the Defect Protocol (Jira Bug + pinning test). Tags gated: `wcag2a`,
   `wcag2aa`.

2. **Lighthouse per wave** (run by the orchestrator): after the QA suite is
   green against the qa environment, `lighthouse.ps1 audit` scores the key
   public pages. Below-budget = gate failure routed to the slice developer
   (same 2-attempt budget). Reports land in
   `output/{project}/.factory/quality/`.

## Commands

| Command | What it does |
|---|---|
| `lighthouse.ps1 test` | Verifies node/npx + a Chromium binary are available |
| `lighthouse.ps1 audit <baseUrl> <outDir> [paths]` | Audits pages (comma-separated paths, default `/`), writes JSON+HTML reports + `lighthouse-summary.txt`, exits 1 if any page is below budget |

Example:

```
powershell -File .claude/quality/lighthouse.ps1 audit http://127.0.0.1:8080 output/editorial-cms/.factory/quality "/,/gallery,/blog"
```

## Budgets

Score budgets (0-100) with env-var overrides — set before calling:

| Env var | Default | Note |
|---|---|---|
| `LH_MIN_PERFORMANCE` | 50 | local port-forward tunnels are slow; this is a disaster floor, the score is tracked as a trend |
| `LH_MIN_ACCESSIBILITY` | 90 | |
| `LH_MIN_SEO` | 90 | |
| `LH_MIN_BEST_PRACTICES` | 80 | |

## Policies

- **Skipped is never passed**: if npx or a Chromium binary is missing, the
  audit prints `SKIPPED` and exits 0 so the pipeline continues — but the
  orchestrator must record it as SKIPPED, exactly like a missing security
  scanner.
- Chrome discovery order: `CHROME_PATH` env → Playwright's chromium cache →
  Microsoft Edge (chromium-based, present on every Windows 11 machine).
- Opt-out: reply `skip lighthouse` at the wave gate for projects with no
  meaningful web surface.
- Local performance scores are trends, not production numbers — the a11y/SEO/
  best-practices scores are environment-independent and are the hard gates.
