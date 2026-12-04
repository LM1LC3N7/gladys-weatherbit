// -----------------------------------------------------------------------------
// Weatherbit answers -> trimmed snapshots (what the cache keeps) -> the pivot
// weather of Gladys in the requested unit system (pure).
//
// Asked with `units=M`: °C, m/s, mb (= hPa), mm, km; humidity, cloud cover
// and precipitation chance in % (0-100).
// -----------------------------------------------------------------------------

import { MAX_ALERTS, MAX_DAYS, MAX_HOURS } from './constants.js';
import { SEVERITY_RANK, toAlertType, toCondition, toSeverity } from './conditions.js';

// Strict values: a missing, null, text or non-finite value stays unknown.
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const percent = (v) => (num(v) !== undefined && v >= 0 && v <= 100 ? v : undefined);
const degrees = (v) => (num(v) !== undefined && v >= 0 && v <= 360 ? v : undefined);
// Plausible ranges: Weatherbit marks a missing value with a sentinel (-999,
// or 0 for a pressure or a visibility); out of range = unknown, never a measure.
const within = (lo, hi) => (v) => (num(v) !== undefined && v >= lo && v <= hi ? v : undefined);
const celsius = within(-90, 65);
const hpa = within(300, 1100);
const speed = within(0, 120);
const km = (v) => (num(v) !== undefined && v > 0 && v <= 1000 ? v : undefined);
const mm = within(0, 2000);
const uv = within(0, 25);
const code = (v) => (Number.isInteger(v) && v >= 0 && v < 10_000 ? v : undefined);
// A Unix time in seconds between 2000 and 2100, as an ISO string.
const unix = (v) =>
  Number.isFinite(v) && v > 946_684_800 && v < 4_102_444_800
    ? new Date(v * 1000).toISOString()
    : undefined;
// "2026-12-04T13:00:00" or "2026-12-04 13:00" in UTC (Weatherbit omits the Z).
const utc = (v) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?$/.test(v)) {
    return undefined;
  }
  const ms = Date.parse(`${v.replace(' ', 'T')}${v.length === 16 ? ':00' : ''}Z`);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
};
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]+/g;
const str = (v, max) =>
  typeof v === 'string' ? v.replace(CONTROL, ' ').trim().slice(0, max) || undefined : undefined;
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const isDay = (pod) => (pod === 'd' ? true : pod === 'n' ? false : undefined);

export class AnswerError extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'AnswerError';
  }
}

/** The envelope of a Weatherbit answer: an object, else an AnswerError. */
function envelope(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new AnswerError('unreadable answer');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AnswerError('not a Weatherbit answer');
  }
  return body;
}

function dataOf(body) {
  if (!Array.isArray(body.data)) throw new AnswerError('not a Weatherbit answer');
  return body.data;
}

/** /current -> the current conditions; throws an AnswerError. */
export function parseCurrent(text) {
  const d = obj(dataOf(envelope(text))[0]);
  const current = {
    asOf: unix(d.ts) ?? utc(d.ob_time),
    temperature: celsius(d.temp),
    apparent: celsius(d.app_temp),
    dewPoint: celsius(d.dewpt),
    humidity: percent(d.rh),
    pressure: hpa(d.slp) ?? hpa(d.pres),
    windSpeed: speed(d.wind_spd),
    windGust: speed(d.gust),
    windDirection: degrees(d.wind_dir),
    visibility: km(d.vis),
    cloudCover: percent(d.clouds),
    uvIndex: uv(d.uv),
    condition: code(obj(d.weather).code),
    isDay: isDay(d.pod),
  };
  if (current.asOf === undefined || current.temperature === undefined) {
    throw new AnswerError('answer without current weather');
  }
  return current;
}

const TZ = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/;

/**
 * Noon of a calendar day in a time zone, as an ISO string: the core matches
 * the days by calendar date, noon stays on the right date even when the
 * server of Gladys runs a few hours off the location. Without a readable
 * time zone, noon UTC.
 */
export function localNoon(date, timezone) {
  const guess = Date.parse(`${date}T12:00:00Z`);
  if (typeof timezone !== 'string' || timezone.length > 64 || !TZ.test(timezone)) {
    return new Date(guess).toISOString();
  }
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
        .formatToParts(new Date(guess))
        .map((p) => [p.type, p.value]),
    );
    const asUtc = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second),
    );
    const offset = asUtc - guess;
    return Number.isFinite(offset) && Math.abs(offset) <= 15 * 3600_000
      ? new Date(guess - offset).toISOString()
      : new Date(guess).toISOString();
  } catch {
    return new Date(guess).toISOString();
  }
}

/** /forecast/daily -> the days (local noon of each date); throws an AnswerError. */
export function parseDaily(text) {
  const body = envelope(text);
  const timezone = body.timezone;
  const seen = new Set();
  return dataOf(body)
    .slice(0, 20)
    .map((raw) => {
      const d = obj(raw);
      const date =
        typeof d.valid_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.valid_date)
          ? d.valid_date
          : undefined;
      if (date === undefined || !Number.isFinite(Date.parse(`${date}T12:00:00Z`))) return null;
      return {
        noon: localNoon(date, timezone),
        min: celsius(d.min_temp),
        max: celsius(d.max_temp),
        condition: code(obj(d.weather).code),
        precipitation: mm(d.precip),
        precipitationChance: percent(d.pop),
        uvIndex: uv(d.uv),
        humidity: percent(d.rh),
        windSpeed: speed(d.wind_spd),
        windGust: speed(d.wind_gust_spd),
        windDirection: degrees(d.wind_dir),
        sunrise: unix(d.sunrise_ts),
        sunset: unix(d.sunset_ts),
      };
    })
    .filter((d) => {
      if (!d || d.min === undefined || d.max === undefined || seen.has(d.noon)) return false;
      seen.add(d.noon);
      return true;
    });
}

/** /forecast/hourly -> the hours; throws an AnswerError. */
export function parseHourly(text) {
  return dataOf(envelope(text))
    .slice(0, 72)
    .map((raw) => {
      const h = obj(raw);
      return {
        start: unix(h.ts) ?? utc(h.timestamp_utc),
        temperature: celsius(h.temp),
        apparent: celsius(h.app_temp),
        humidity: percent(h.rh),
        pressure: hpa(h.slp) ?? hpa(h.pres),
        windSpeed: speed(h.wind_spd),
        windGust: speed(h.wind_gust_spd),
        windDirection: degrees(h.wind_dir),
        cloudCover: percent(h.clouds),
        precipitation: mm(h.precip),
        precipitationChance: percent(h.pop),
        uvIndex: uv(h.uv),
        condition: code(obj(h.weather).code),
        isDay: isDay(h.pod),
      };
    })
    .filter((h) => h.start !== undefined && h.temperature !== undefined);
}

/** /alerts -> the alerts (no list = an AnswerError, an empty list = none). */
export function parseAlerts(text) {
  const body = envelope(text);
  if (!Array.isArray(body.alerts)) throw new AnswerError('not a Weatherbit answer');
  const seen = new Set();
  return body.alerts
    .slice(0, 50)
    .map((raw) => {
      const a = obj(raw);
      const regions = Array.isArray(a.regions)
        ? a.regions
            .slice(0, 10)
            .map((r) => str(r, 60))
            .filter(Boolean)
        : [];
      return {
        title: str(a.title, 100),
        description: str(a.description, 4000),
        regions: regions.join(', ').slice(0, 600) || undefined,
        severity: toSeverity(a.severity),
        start: utc(a.onset_utc) ?? utc(a.effective_utc),
        end: utc(a.ends_utc) ?? utc(a.expires_utc),
        expires: utc(a.expires_utc),
      };
    })
    .filter((a) => {
      if (a.title === undefined) return false;
      const key = `${a.title}|${a.start}|${a.regions}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

const round = (v, digits = 1) => (v === undefined ? undefined : Number(v.toFixed(digits)));

function converters(units) {
  if (units === 'us') {
    return {
      temp: (c) => (c === undefined ? undefined : round((c * 9) / 5 + 32)),
      speed: (ms) => (ms === undefined ? undefined : round(ms * 2.2369363)),
      length: (mm) => (mm === undefined ? undefined : round(mm / 25.4, 2)),
      distance: (km) => (km === undefined ? undefined : round(km / 1.609344)),
    };
  }
  return {
    temp: (c) => round(c),
    speed: (ms) => round(ms),
    length: (mm) => round(mm),
    distance: (km) => round(km),
  };
}

// Only the known fields: an unknown value is left out, never sent as 0.
const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

const dayEnd = (d) => Date.parse(d.noon) + 12 * 3600_000;

/**
 * The pivot weather from the kept data sets (`current` is required, the
 * others may be null). `nowMs` (wall clock) drops the past hours and days;
 * `serverNowMs` (the Date header of the alerts answer + the time elapsed
 * since) drops the expired alerts; without it no alert is called expired.
 */
export function toPivot({ current: c, daily, hourly, alerts }, { units, nowMs, serverNowMs }) {
  const u = converters(units);
  const pivot = defined({
    temperature: u.temp(c.temperature),
    weather: toCondition(c.condition),
    datetime: c.asOf,
    apparent_temperature: u.temp(c.apparent),
    dew_point: u.temp(c.dewPoint),
    humidity: round(c.humidity, 0),
    pressure: round(c.pressure),
    wind_speed: u.speed(c.windSpeed),
    wind_gust: u.speed(c.windGust),
    wind_direction: round(c.windDirection, 0),
    visibility: u.distance(c.visibility),
    cloud_cover: round(c.cloudCover, 0),
    uv_index: round(c.uvIndex, 0),
    is_day: c.isDay,
  });
  if (hourly) {
    pivot.hours = hourly
      .filter((h) => Date.parse(h.start) + 3600_000 > nowMs)
      .slice(0, MAX_HOURS)
      .map((h) =>
        defined({
          temperature: u.temp(h.temperature),
          weather: toCondition(h.condition),
          datetime: h.start,
          apparent_temperature: u.temp(h.apparent),
          humidity: round(h.humidity, 0),
          pressure: round(h.pressure),
          wind_speed: u.speed(h.windSpeed),
          wind_gust: u.speed(h.windGust),
          wind_direction: round(h.windDirection, 0),
          cloud_cover: round(h.cloudCover, 0),
          precipitation: u.length(h.precipitation),
          precipitation_probability: round(h.precipitationChance, 0),
          uv_index: round(h.uvIndex, 0),
          is_day: h.isDay,
        }),
      );
  }
  if (daily) {
    pivot.days = daily
      .filter((d) => dayEnd(d) > nowMs)
      .slice(0, MAX_DAYS)
      .map((d) =>
        defined({
          temperature_min: u.temp(d.min),
          temperature_max: u.temp(d.max),
          datetime: d.noon,
          weather: toCondition(d.condition),
          humidity: round(d.humidity, 0),
          wind_speed: u.speed(d.windSpeed),
          wind_gust: u.speed(d.windGust),
          wind_direction: round(d.windDirection, 0),
          precipitation: u.length(d.precipitation),
          precipitation_probability: round(d.precipitationChance, 0),
          uv_index: round(d.uvIndex, 0),
          sunrise: d.sunrise,
          sunset: d.sunset,
        }),
      );
    // The sun of the current conditions: the day that holds `asOf`.
    const asOf = Date.parse(c.asOf);
    const today = daily.find((d) => dayEnd(d) - 86_400_000 <= asOf && asOf < dayEnd(d));
    if (today?.sunrise) pivot.sunrise = today.sunrise;
    if (today?.sunset) pivot.sunset = today.sunset;
  }
  if (alerts) {
    pivot.alerts = alerts
      .filter(
        (a) => !(serverNowMs !== undefined && a.expires && Date.parse(a.expires) <= serverNowMs),
      )
      .sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity])
      .slice(0, MAX_ALERTS)
      .map((a) =>
        defined({
          severity: a.severity,
          event: a.title,
          type: toAlertType(a.title),
          description:
            [a.regions, a.description].filter(Boolean).join('\n\n').slice(0, 5000) || undefined,
          start: a.start,
          end: a.end,
        }),
      );
  }
  return pivot;
}
