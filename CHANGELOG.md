# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

## [Unreleased]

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
