# Penpot Integration (self-hosted)

The factory publishes every project's approved UX design documents to
**Penpot** (open-source design platform) — one Penpot **project per factory
project**, one **file per design document** (Design System, Wireframes,
User Flows), each file's first page carrying the document as a vertical
stack of monospace text boards (one per top-level section, so the ASCII
wireframes render faithfully). Penpot is the canvas where humans iterate on
the design; the factory only creates and updates its own `factory:*` boards
(re-publishing deletes and rewrites them) and never touches human work.

## Why self-hosted (not Penpot cloud)

Penpot's cloud (`design.penpot.app`) sits behind a Cloudflare bot challenge
that returns an HTML "Just a moment..." page (HTTP 403) to every non-browser
request — access tokens never reach the API. So the factory runs Penpot
locally via Docker Compose on Docker Desktop (outside minikube, so it does
not consume the cluster's memory budget).

## Setup (one-time)

1. **Start Penpot** (first run pulls ~2-3 GB of images):
   ```
   docker compose -p penpot -f .claude/penpot/docker-compose.yaml up -d
   ```
   UI comes up at http://localhost:9001 after the backend finishes booting
   (~1-2 min; watch `docker logs penpot-penpot-backend-1`).

2. **Register the factory profile** — either in the UI (Register at
   http://localhost:9001; email verification is disabled locally), or via
   the API:
   ```powershell
   $b = "http://localhost:9001/api/rpc/command"
   $h = @{ Accept = "application/json" }
   $prep = Invoke-RestMethod "$b/prepare-register-profile" -Method POST -ContentType application/json -Headers $h -Body (@{ fullname="Software Factory"; email="factory@local.dev"; password="<choose-a-password>" } | ConvertTo-Json)
   Invoke-RestMethod "$b/register-profile" -Method POST -ContentType application/json -Headers $h -Body (@{ token=$prep.token } | ConvertTo-Json)
   ```

3. `copy config.local.ps1.example config.local.ps1` and fill in
   `PENPOT_URL`, `PENPOT_EMAIL`, `PENPOT_PASSWORD`.

4. Verify: `powershell -ExecutionPolicy Bypass -File .claude/penpot/penpot.ps1 test`
   -> `OK - authenticated as Software Factory <factory@local.dev>`

Stop / start later with `docker compose -p penpot -f .claude/penpot/docker-compose.yaml stop|start`.

## Commands

| Command | What it does |
|---|---|
| `test` | Logs in, prints the account and default team |
| `ensure-project <name>` | Creates the Penpot project if missing (idempotent), prints its id |
| `publish <project> <title> <md-file>` | Ensures file `<title>` in the project and (re)fills its first page with the markdown's sections as text boards. Re-publishing deletes and rewrites only `factory:*` boards. |
| `url <project>` | Prints the project's dashboard URL |

## Pipeline wiring

Step 4b (UX Designer): after the design documents are written and published
to Confluence, the ORCHESTRATOR (the ux-designer agent has no shell) runs:

```
penpot.ps1 ensure-project "{project_name}"
penpot.ps1 publish "{project_name}" "Design System" output/{p}/design/design-system.md
penpot.ps1 publish "{project_name}" "Wireframes"    output/{p}/design/wireframes.md
penpot.ps1 publish "{project_name}" "User Flows"    output/{p}/design/user-flows.md
```

Missing config / server down -> the pre-flight offers **skip penpot**;
publishing failures never gate a build.

## Notes / limitations

- Auth is a **login session cookie** (email/password), not an access token —
  the self-hosted RPC endpoints ignore the `Authorization: Token` header.
- The factory publishes the design **documents** as structured text boards —
  a faithful, versioned mirror of the approved design. Turning them into
  visual mockups is the human designer's work in Penpot (the point of putting
  them there).
- The `penpot-exporter` container may crash-loop (chromium/PDF export) — that
  only affects export-to-image/PDF; editing, the API, and factory publishing
  are unaffected.
- All API calls go through `penpot.ps1` (RPC endpoints under
  `/api/rpc/command/*`, JSON in/out). Text shapes need full geometry
  (selrect/points/transform) and the file update needs `revn` + `vern` — the
  client builds these; do not call the API by hand.
- ASCII-only script (Windows PowerShell 5.1 reads UTF-8 as ANSI); markdown is
  read as UTF-8 explicitly so non-ASCII design text survives.
