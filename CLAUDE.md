# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for
human contributors.

## What this is

A Gladys Assistant **external integration** of type `weather`: a Node.js
service (Node 22+, ESM, no build step) in its own sandboxed Docker container,
talking to Gladys through `@gladysassistant/integration-sdk` (v0.16). It
answers `onWeatherGet` with the pivot weather format, from the **Weatherbit
API v2.0**, with the user's own API key. Unofficial: not affiliated with
Weatherbit. No devices, no states.

## Commands

```bash
npm install
npm test                 # node --test --test-timeout=60000
npm run lint
npm run format:check
npm run audit            # npm audit --omit=dev
node scripts/mutants.mjs # mutants of scripts/mutants.json, one at a time (use memcap)
```

## Architecture

```
index.js            SDK wiring only (handlers registered before connect())
src/app.js          WeatherbitApp: copies per location and data set, one call
                    at a time, budget, pauses, refusal, holds, /data, status,
                    test button
src/budget.js       calls of the last 24 hours in one-hour slices (pure)
src/config.js       config_schema normalized (invalid fields named, never echoed)
src/weatherbit.js   URLs, Retry-After, error envelope (pure)
src/pivot.js        answers -> trimmed snapshots -> pivot weather, units (pure)
src/conditions.js   weather codes, severities, alert phenomena (pure)
src/store.js        /data/state.json: read (missing = empty, unreadable = error),
                    one write queue, atomic rename
src/http.js         the only network access: timeout, no redirect, 1 MB cap
src/i18n.js         runtime texts (en/fr)
test/helpers/       clock that advances, fake fetch, memory /data, keys built at run time
```

## Rules

- The API key travels in the query string (Weatherbit has no header for it):
  no URL ever reaches a log, a status, an error or `/data`. Field errors name
  the field, never the value. Test keys are built at run time.
- Decisions (copy ages, pauses, budget, spacing, holds) use the injected
  `monotonic` clock; the wall clock only dates `/data` and drops past hours
  and days.
- One call at a time, never two within `CALL_GAP`; a wait is cut by `stop()`.
- Every call is counted and written before it leaves. `/data` unreadable or
  slow to read = no call; an unreadable count (or `{}`) = reserve of 2 calls
  for 25 h; a write that fails or takes over 1 s = no call until a write has
  succeeded in this process (restarts add nothing), then a reserve of 2 calls
  for 25 h, lifted by a write that lands. `stop()` waits for `/data` 1 s at
  most; one write runs and one waits (the newest state).
- Weatherbit sentinels (-999, a pressure or visibility of 0) are out of the
  plausible ranges of `pivot.js`: unknown, never a measure.
- A 401/403 is a refusal only on `/current`, with Weatherbit's error body,
  twice in a row; on another data set it is "not in your plan" (24 h hold).
- An extra that fails never pauses the current conditions.
- An unknown value stays out of the answer, never 0.
- Unit tests for every change; `npm run format:check`, `lint`, `test` before
  a commit. Update `docs/`, `README.md`, `TODO.md` and `CHANGELOG.md` with it.
