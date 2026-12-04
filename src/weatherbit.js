// -----------------------------------------------------------------------------
// The URLs of the Weatherbit API v2.0 (pure), read only:
//
//   current  GET /current?lat&lon&units=M&key
//   daily    GET /forecast/daily?lat&lon&days=7&units=M&key
//   hourly   GET /forecast/hourly?lat&lon&hours=24&units=M&key   (paid plans)
//   alerts   GET /alerts?lat&lon&key                            (paid plans)
//
// Weatherbit takes the key in the query string only (no header). Always
// metric: one copy serves both unit systems. No `lang`: the conditions are
// read from their codes, never from the text. Coordinates are rounded to 3
// decimals (about 100 m) before they leave Gladys.
// -----------------------------------------------------------------------------

import { API_BASE, FORECAST_DAYS, FORECAST_HOURS } from './constants.js';

export const round3 = (value) => Math.round(value * 1000) / 1000;

const PATHS = {
  current: '/current',
  daily: '/forecast/daily',
  hourly: '/forecast/hourly',
  alerts: '/alerts',
};

export function datasetUrl(dataset, { latitude, longitude, apiKey }) {
  const params = new URLSearchParams({
    lat: String(round3(latitude)),
    lon: String(round3(longitude)),
  });
  if (dataset === 'daily') params.set('days', String(FORECAST_DAYS));
  if (dataset === 'hourly') params.set('hours', String(FORECAST_HOURS));
  if (dataset !== 'alerts') params.set('units', 'M');
  params.set('key', apiKey);
  return `${API_BASE}${PATHS[dataset]}?${params}`;
}

/**
 * Retry-After in milliseconds: delta-seconds, or an HTTP date compared with
 * the server's own Date header (never with the local clock). Undefined when
 * unreadable.
 */
export function retryAfterMs(value, serverDate) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (/^\d{1,9}$/.test(text)) return Number(text) * 1000;
  const at = Date.parse(text);
  const now = typeof serverDate === 'string' ? Date.parse(serverDate) : NaN;
  if (!Number.isFinite(at) || !Number.isFinite(now)) return undefined;
  return Math.max(0, at - now);
}

/**
 * Is this body the error envelope of Weatherbit (`{"error": "..."}`)? Only
 * then is a 401/403 about the key: an HTML page of a proxy is not.
 */
export function isApiError(text) {
  try {
    const body = JSON.parse(text);
    return Boolean(body) && typeof body === 'object' && typeof body.error === 'string';
  } catch {
    return false;
  }
}
