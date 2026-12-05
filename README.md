# gladys-weatherbit

**Unofficial** [Gladys Assistant](https://gladysassistant.com) integration (type `weather`) that makes
**Weatherbit** the weather provider of Gladys: current conditions and a 7-day forecast (free plan), plus the
24-hour forecast and the official alerts (paid plans), from the official
[Weatherbit API v2.0](https://www.weatherbit.io/api) with **your own API key**. Not affiliated with Weatherbit.

> Never tested with a real Weatherbit key: written from the API documentation and checked against fake servers.

- User guide: [English](docs/en.md) · [Français](docs/fr.md)
- The free plan allows 50 calls a day and 1 per second, for non-commercial use. The integration reads the
  current conditions of a location at most once per refresh interval (60 minutes by default) and the forecast
  at most every 3 hours: about 32 calls a day for one house. A budget per rolling 24 hours (45 by default)
  stops the calls before the quota.
- Data: [Weatherbit.io](https://www.weatherbit.io).

## How it works

|                              |                                                                                                                                                                                                                                                             |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gladys asks (`onWeatherGet`) | answered from the copies of the location; the data sets due are read first: `/current`, `/forecast/daily`, then `/forecast/hourly`, `/alerts`                                                                                                               |
| Pace                         | one call at a time, never two within 1.1 s; every call counted in `/data` before it leaves (rolling 24 h, one-hour slices)                                                                                                                                  |
| 401/403                      | on `/current` with Weatherbit's error body: tried once more, twice in a row = refused (two salted marks in `/data`); on the extras: "not in plan" 24 h                                                                                                      |
| 429 / errors                 | pause: `Retry-After` (60 s - 6 h) or 15 min doubled / 60 s doubled up to 1 h; an extra that fails pauses nothing                                                                                                                                            |
| `/data/state.json`           | call count, pause, refused marks, holds, last answers under a salted hash of the location (no secret, no coordinates); unreadable = nothing sent; a write that fails or takes over 1 s = nothing sent until one succeeded, then a reserve of 2 calls / 25 h |
| Test button                  | one call to `/current` at the first located house; lifts a refusal on success; once per 30 s                                                                                                                                                                |

## Development

```bash
npm install
npm test             # node --test (the SDK's fake Gladys, a fake Weatherbit, a clock that advances)
npm run lint
npm run format:check
npm run audit
node scripts/mutants.mjs   # mutation check of the guards (not in the CI)
node scripts/cover.mjs cover.png
```

Code layout and rules: [CLAUDE.md](CLAUDE.md). Changes: [CHANGELOG.md](CHANGELOG.md). Open points:
[TODO.md](TODO.md).

## License

Apache-2.0 (see `LICENSE`). No third-party code: see `THIRD_PARTY_NOTICES.md`.

Weatherbit and its logo are trademarks of Weatherbit, LLC. This integration is unofficial and is not affiliated with, endorsed or sponsored by Weatherbit, LLC.
