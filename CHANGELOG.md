# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

## [Unreleased]

## [0.1.3] - 2026-12-09

### Changed

- Cover: the official logo of Weatherbit (with its trademark notice)

## [0.1.2] - 2026-12-05

### Changed

- Trademark notice for Weatherbit and its logo (README, docs, third-party notices)

## [0.1.1] - 2026-12-04

### Added

- Weatherbit as the weather provider of Gladys: current conditions and 7 days
  of forecast (free plan), the 24-hour forecast and the official alerts as
  options (paid plans), in metric or US units, with the user's own API key.
- Copies per location and data set: the current conditions once per refresh
  interval (60 minutes by default), the forecasts at most every 3 hours.
- One call at a time, 1.1 s apart; a budget of calls per rolling 24 hours (45
  by default, under the 50 of the free plan); pauses after 429 and errors; all
  kept in `/data` across restarts.
- A key refused twice in a row is no longer sent; "Test Weatherbit" checks it
  and lifts the refusal. A data set outside the plan (403) is held 24 hours,
  never taken as a refused key.

### Fixed

- A call leaves only once its count is written in `/data`: a write that fails
  or takes over 1 s sends nothing until a write has succeeded since the start
  (restarts on a `/data` that cannot be written never add calls), then only a
  reserve of 2 calls for 25 hours, lifted once a write lands.
- No call leaves when the write left too little time before Gladys gives up.
- `stop()` waits for `/data` 1 s at most; writes no longer pile up while
  `/data` hangs (one runs, one waits with the newest state).
- `/data` is refused from its size before it is read; an empty `{}` file is
  not taken as a new one (reserve of 2 calls).
- The sentinel values of Weatherbit (-999, a pressure or visibility of 0) are
  left unknown, never published as measures.

[Unreleased]: https://github.com/LM1LC3N7/gladys-weatherbit/compare/v0.1.3...HEAD
[0.1.3]: https://github.com/LM1LC3N7/gladys-weatherbit/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/LM1LC3N7/gladys-weatherbit/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-weatherbit/releases/tag/v0.1.1
