// -----------------------------------------------------------------------------
// The configuration screen, normalized. An invalid field is named, its value
// never repeated (the API key above all).
// -----------------------------------------------------------------------------

import { createHash } from 'node:crypto';
import {
  BUDGET_DEFAULT,
  BUDGET_MAX,
  BUDGET_MIN,
  REFRESH_DEFAULT_MIN,
  REFRESH_MAX_MIN,
  REFRESH_MIN_MIN,
} from './constants.js';

// Defaults: they MUST match the `default` values of the manifest
// (test/manifest.test.js checks it).
export const DEFAULTS = {
  refresh_minutes: REFRESH_DEFAULT_MIN,
  daily_budget: BUDGET_DEFAULT,
  hourly: false,
  alerts: false,
};

function integer(value, { min, max, fallback }) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || !Number.isInteger(n)) return undefined;
  if (n < min || n > max) return undefined;
  return n;
}

function flag(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return undefined;
}

/**
 * Returns `{ configured, errors, value }`. `configured` is false while the key
 * is empty (fresh install); `errors` lists the invalid keys.
 *
 * A Weatherbit key is 32 hexadecimal characters; letters and digits from 16
 * to 64 are accepted (a key travels in the query string: anything else, a
 * space, a line break, would change the URL).
 */
export function normalizeConfig(raw = {}) {
  const config = raw && typeof raw === 'object' ? raw : {};
  const errors = [];
  const apiKey = typeof config.api_key === 'string' ? config.api_key.trim() : '';
  const configured = apiKey.length > 0;
  if (!/^[A-Za-z0-9]{16,64}$/.test(apiKey)) errors.push('api_key');

  const refreshMinutes = integer(config.refresh_minutes, {
    min: REFRESH_MIN_MIN,
    max: REFRESH_MAX_MIN,
    fallback: DEFAULTS.refresh_minutes,
  });
  if (refreshMinutes === undefined) errors.push('refresh_minutes');
  const dailyBudget = integer(config.daily_budget, {
    min: BUDGET_MIN,
    max: BUDGET_MAX,
    fallback: DEFAULTS.daily_budget,
  });
  if (dailyBudget === undefined) errors.push('daily_budget');
  const hourly = flag(config.hourly, DEFAULTS.hourly);
  if (hourly === undefined) errors.push('hourly');
  const alerts = flag(config.alerts, DEFAULTS.alerts);
  if (alerts === undefined) errors.push('alerts');

  if (errors.length > 0) return { configured, errors, value: null };
  return {
    configured,
    errors,
    value: {
      apiKey,
      // The full hash stays in memory only: it tells a key changed while
      // running from the refused one, whatever the marks of /data say.
      keyId: createHash('sha256').update(apiKey).digest('hex'),
      refreshMs: refreshMinutes * 60_000,
      dailyBudget,
      hourly,
      alerts,
    },
  };
}
