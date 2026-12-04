// -----------------------------------------------------------------------------
// Endpoints, pacing and limits. Every delay is in milliseconds.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

/** The version of this integration, from package.json (copied in the image). */
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export const VERSION = pkg.version;
export const REPO_URL = 'https://github.com/LM1LC3N7/gladys-weatherbit';
export const USER_AGENT = `gladys-weatherbit/${VERSION} (+${REPO_URL})`;

/** The official Weatherbit API v2.0 (weatherbit.io/api). */
export const API_BASE = 'https://api.weatherbit.io/v2.0';

// The data sets, in the order they are asked for: the current conditions
// first (Gladys needs them), the others are optional extras.
export const DATASETS = ['current', 'daily', 'hourly', 'alerts'];

// An answer is a few KB (alerts carry long texts): cut before 1 MB is read.
export const MAX_BODY_BYTES = 1_000_000;
// One call; Gladys waits 15 s for the whole weather.
export const HTTP_TIMEOUT = 5_000;
// Everything of one weather request (waiting for /data, the spacing, the
// calls) ends within this, under the 15 s of Gladys.
export const ANSWER_BUDGET = 13_000;
// A call with less time than this left does not leave.
export const MIN_CALL_TIME = 1_500;
// Weatherbit allows 1 request per second on the free plan: one call at a
// time, two calls never closer than this.
export const CALL_GAP = 1_100;

// The current conditions (and the alerts) are read at most once per refresh
// interval (minutes, user option); the forecasts at most once per
// FORECAST_MIN (they change about once an hour), never faster than the
// refresh interval.
export const REFRESH_DEFAULT_MIN = 60;
export const REFRESH_MIN_MIN = 30;
export const REFRESH_MAX_MIN = 360;
export const FORECAST_MIN = 3 * 3600_000;

// A copy older than this is never served, even when Weatherbit is down
// (past hours and days are dropped from a kept forecast anyway).
export const STALE = {
  current: 2 * 3600_000,
  alerts: 2 * 3600_000,
  hourly: 6 * 3600_000,
  daily: 24 * 3600_000,
};

// Calls allowed in any 24 hours (counted by this integration). The free plan
// allows 50 a day: 45 keeps a margin for the test button and a clock skew.
export const BUDGET_DEFAULT = 45;
export const BUDGET_MIN = 5;
export const BUDGET_MAX = 100_000;
// The budget window and the width of one bucket of the count.
export const BUDGET_WINDOW = 24 * 3600_000;
export const BUCKET = 3600_000;

// The free plan gives 7 days of forecast; Gladys keeps 24 hours and 8 days.
export const FORECAST_DAYS = 7;
export const FORECAST_HOURS = 24;
export const MAX_HOURS = 24;
export const MAX_DAYS = 8;
export const MAX_ALERTS = 10;

// Pauses after an error: 429 follows Retry-After (else 15 min doubled) within
// 60 s - 6 h, the others double from 60 s up to 1 h.
export const PAUSE_MIN = 60_000;
export const PAUSE_429_BASE = 15 * 60_000;
export const PAUSE_MAX_429 = 6 * 3600_000;
export const PAUSE_MAX_ERROR = 3600_000;
// A data set refused by the plan (HTTP 403 on a forecast or the alerts while
// the key is accepted): not asked again for this long.
export const NOT_IN_PLAN_HOLD = 24 * 3600_000;

// /data: read within 2 s, else re-read every 10 s (one read at a time).
export const STATE_READ_TIMEOUT = 2_000;
export const STATE_RETRY = 10_000;
// A weather request waits at most this long for /data.
export const STATE_WAIT = 2_000;
// The longest wait for the write of a call count (else: the reserve), and
// for the pending writes of /data in stop().
export const SAVE_WAIT = 1_000;
export const STOP_WAIT = 1_000;
// getConfig() failing: retried from 5 s, doubling, up to 5 minutes.
export const CONFIG_RETRY_MIN = 5_000;
export const CONFIG_RETRY_MAX = 5 * 60_000;
// The test button: one call per 30 s at most.
export const TEST_SPACING = 30_000;

// At most this many locations kept (memory and /data).
export const MAX_CACHE_ENTRIES = 8;

// The test button reads here when no house is located (Greenwich, London:
// no personal data).
export const FALLBACK_POINT = { latitude: 51.477, longitude: 0 };

export const ACTIONS = { TEST: 'test_connection' };
