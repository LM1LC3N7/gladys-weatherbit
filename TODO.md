# TODO

## Decisions

- **Logo (2026-12-09)**: official logo taken from the header of https://www.weatherbit.io (cdn.weatherbit.io, white SVG on a dark card); /terms has no logo or brand rule (CC BY-NC-SA attribution clause only; holder Weatherbit, LLC read there); trademark notice kept.
- Version 0.1.0 set by hand (package.json, lock, manifest, `docker_image`).
  The User-Agent reads the version from package.json.
- SDK `^0.16.1` (latest on npm on 2026-12-04). Manifest: `gladys_version`
  `>=5.1.0`, category `environment` only, no `keywords`/`countries`
  (Weatherbit covers the world).
- Type `weather` (like gladys-apple-weatherkit), not devices like
  gladys-weatherlink: Weatherbit is a forecast service, Gladys shows it in the
  weather widget, the assistant and the weather-alert scene triggers. The
  pacing, `/data`, the pauses and the refusal follow gladys-apple-weatherkit;
  the one-call-at-a-time spacing and the answer guards follow both.
- No reference client: written from the official API documentation only (no
  license to check). API alive on 2026-12-04 (`/v2.0/current` without a key:
  403 "API key is required"); the free plan is still open to sign-ups.
- Free plan (pricing page, 2026-12-04): 50 calls a day, 1 per second, current +
  7-day daily forecast; hourly forecast and alerts are paid. Hence `days=7`,
  the hourly forecast and the alerts as options off by default, and a 403 on
  them (or on the daily forecast) = "not in your plan", held 24 hours, never a
  refusal of the key.
- Budget counted over a rolling 24 hours in one-hour slices (never below the
  calls of any 24 hours, whatever the reset time of Weatherbit), 45 by
  default; an unreadable count in `/data` (or a `{}` file) leaves a reserve of
  2 calls for 25 h. A write of the count that fails or takes over 1 s (review
  r1, I1): no call until a write has succeeded in this process, so 40
  restarts on a /data that cannot be written send nothing (a per-process
  reserve would give 2 calls per restart); once a write succeeded, a reserve
  of 2 calls for 25 h, lifted by a write that lands after them. Limit: a 429
  pause that could not be written is lost if /data becomes writable again
  across a restart (nothing else can keep it).
- The key: refused only after two 401/403 in a row on `/current` with the JSON
  error body of Weatherbit (a proxy page is a pause). `/data` keeps two 8-bit
  marks with different labels; while running, the full hash in memory decides,
  so a new key is always tried.
- Always `units=M`, no `lang`: one copy serves metric and US users; conditions
  from the codes, never from the text. Coordinates rounded to 3 decimals.
- Days dated at local noon in the time zone of the answer (the core matches
  days by calendar date); noon UTC when the zone is unreadable.
- Sea-level pressure (`slp`) preferred to the station pressure (`pres`).
  Severities: Warning → severe, Watch → moderate, Advisory and others → minor.
  Smoke, haze and mist → fog; sand/dust → sandstorm; freezing fog →
  freezing-fog; 900 "unknown precipitation" → unknown.
- An extra (forecast, alerts) that fails (5xx, network, unreadable) pauses
  nothing: that data set of that location waits one interval. Without a
  current copy no extra is asked (it would only spend the quota).

## Before announcing

- [ ] Test with a real Weatherbit key (free plan) on a real Gladys 5.3: the
      weather widget (current, days), the assistant, the test button, the
      calls per day; then a paid key for the hourly forecast and the alerts.
- [ ] Turn on "Private vulnerability reporting" (SECURITY.md points there).
- [ ] Add the `gladys-assistant-integration` topic to publish in the store.

## To confirm with a real key

- [ ] What a free key gets on `/forecast/hourly` and `/alerts`: 403 with the
      JSON error body (assumed), or something else.
- [ ] The body of a 403 for an invalid or not yet activated key (JSON
      `{"error": ...}` assumed, from the documentation and a call without key).
- [ ] When Weatherbit resets the daily quota, and whether a 429 carries
      `Retry-After`.
- [ ] The `ts` of the daily forecast (not used: the day is dated from
      `valid_date` and the time zone).

## Ideas

- `/v2.0/subscription/usage` (calls left), if it does not count in the quota,
  for the test button.
- Air quality (`/current/airquality`, paid) once the pivot format has it.

## Next patch

- Review r2 minors (`_lots/lot28/reviews/weatherbit-r2.md`): add tests for the spare budget lifted by an older write (`seq`), for the `writeBlock()` status, and for the wind speed bound (999 m/s); 4 reviewer mutants on the spare-budget code and bounds survive.
