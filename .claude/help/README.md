# In-App User Guide + Contextual Help

Generated web apps ship their user guide **inside the application** — a `/help`
route with the full guide AND a contextual "?" on every screen that opens the
help for the page the user is on — illustrated with **real screenshots** of the
running app (never hand-drawn).

## The three pieces

1. **In-app Help feature** (built by a developer as a specced product feature):
   - `/help` — the full guide, navigable in-app
   - a persistent Help button (`?`) in the app chrome that opens a **contextual
     panel**: the guide section for the current route, with a "full guide" link
   - screenshots rendered inline from `public/help/`

2. **Guide content + contextual map** (authored by the technical-writer):
   - `docs/user-guide/*.md` — one file per area, each with a stable H1
   - a compiled `docs/user-guide/help-content.json` the app bundles/serves:
     `[{ id, title, route, screenshot, bodyHtml }]`
   - the `route` field is the contextual key: the Help button matches the
     current path to the best `route` and shows that entry

3. **Screenshots** (captured from the LIVE deployment by this client):
   - `screenshots.ps1 capture <baseUrl> <manifest> <outDir> [email] [password]`
   - `docs/user-guide/help-screenshots.json` lists each shot (name, path, auth,
     optional `waitFor`/`viewport`/`fullPage`)
   - output PNGs go to `public/help/` so they ship with the build and render
     in-app; re-captured as the UI changes so they stay current

## Commands

| Command | What it does |
|---|---|
| `test` | Verifies node + a Chromium binary |
| `capture <baseUrl> <manifest> <outDir> [email] [password]` | Screenshots each manifest entry (logs in once for `auth` shots) into outDir |

Example (run from the factory root, against a live tunnel):

```
powershell -File .claude/help/screenshots.ps1 capture http://127.0.0.1:8080 \
  output/{p}/docs/user-guide/help-screenshots.json output/{p}/public/help \
  admin@{p}.local "SeedPassword"
```

## Pipeline wiring (Step 4g.7)

After the app is deployed and validated, the orchestrator: (1) runs the
technical-writer to produce `docs/user-guide/` + `help-content.json` +
`help-screenshots.json`; (2) captures screenshots from the live deployment via
this client into `public/help/`; (3) the in-app Help feature (specced by the
product-manager, built by a developer) serves them. The guide is ALSO published
to Confluence as before. Screenshots are DATA and never gate a build; a missing
toolchain is reported SKIPPED, never a silent pass.

## Notes

- Login for `auth` shots is form-based (type-based selectors by default; a
  leading `{"login": {...}}` manifest entry overrides them).
- Uses the PROJECT's own playwright/chromium (the capture runner resolves
  playwright from the project's `node_modules`).
- ASCII-only script (Windows PowerShell 5.1).
