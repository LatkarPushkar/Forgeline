# PostHog Integration (PostHog Cloud)

Product analytics for every generated web app: pageviews, autocaptured
interactions, and identified staff users (id + role only — never name/email),
visible in PostHog's funnels, trends, and session views.

## Why PostHog Cloud (not self-hosted)

PostHog's self-host stack needs ClickHouse + Kafka + Redis (~4GB+) — too heavy
next to the factory's minikube cluster. The cloud free tier (1M events/month)
is generous, and unlike some SaaS (see Penpot), its ingestion API is built for
programmatic access. Self-hosted PostHog works identically if you ever run one
— point the hosts at it.

## Setup (one-time, ~2 minutes)

1. Free account at https://us.posthog.com
2. Project Settings → copy the **Project API key** (`phc_…` — a public client
   key, safe in browsers)
3. `copy config.local.ps1.example config.local.ps1`, paste the key
4. Verify: `powershell -ExecutionPolicy Bypass -File .claude/posthog/posthog.ps1 test`

## How generated apps are instrumented (the runtime-key pattern)

**Never `NEXT_PUBLIC_*` env vars** — those are inlined at build time and
factory images build env-less. Instead:

- The app's deployment env carries `POSTHOG_KEY` / `POSTHOG_HOST`
  (empty = analytics fully disabled — the app loads nothing, captures nothing).
- `/api/bootstrap` returns them at runtime as `analytics: { posthogKey,
  posthogHost }` (the same channel feature flags use).
- A `PostHogAnalytics` client component (mounted once in `providers.tsx`)
  initializes `posthog-js` only when a key is present: manual `$pageview` on
  every route change via `usePathname()` (NOT `useSearchParams` — Suspense
  trap in Next 15), `capture_pageleave`, autocapture, and
  `person_profiles: "identified_only"` with `identify(user.id, { role })`.
- Because the key flows at runtime, analytics can be enabled per environment
  (e.g. prod only) by setting the env var — no rebuild.

## Commands

| Command | What it does |
|---|---|
| `test` | Sends a `factory_connection_test` event via ingestion; verifies the personal API key too when configured |
| `capture <event> [k=v ...]` | One orchestrator smoke event (distinct_id `factory`) |
| `url` | Prints the PostHog app URL |

## Privacy defaults

- Staff users are identified by **opaque id + role only** — no name, no email.
- Anonymous visitors stay anonymous (`identified_only`).
- No key configured → zero network calls, zero script load.

## Pipeline wiring

- Pre-flight: `posthog.ps1 test` → `posthog_enabled`; reply `skip posthog` to
  run without analytics.
- The observability-builder wires the instrumentation into each generated app
  (Step 4c.5) following the runtime-key pattern above; the cicd-deployer adds
  the two env placeholders to the deployment manifest.
- Enabling for an environment = set `POSTHOG_KEY` in that env's deployment.
  A publish failure or missing config never gates a build.
