// -----------------------------------------------------------------------------
// Test material: an API key made at run time (never a real one), Weatherbit
// answers shaped after the API v2.0 documentation, a fake fetch, a memory
// /data and a logger that keeps every line.
// -----------------------------------------------------------------------------

import { setFetch } from '../../src/http.js';

/** A key of the real length, built at run time (never a literal). */
export const makeKey = (seed) => [seed, 'b'.repeat(4), 'c9'].join('').repeat(4).slice(0, 32);
export const KEY = makeKey('a1f0');
export const KEY_2 = makeKey('d2e7');

export const CONFIG = { api_key: KEY };

export const HOME = {
  id: 1,
  name: 'Home',
  selector: 'home',
  latitude: 48.85661,
  longitude: 2.35222,
};
export const REQUEST = { latitude: 48.85661, longitude: 2.35222, language: 'fr', units: 'metric' };

const T0 = Date.parse('2026-11-11T10:00:00Z') / 1000;

export function currentBody(patch = {}) {
  return {
    count: 1,
    data: [
      {
        city_name: 'Paris',
        country_code: 'FR',
        timezone: 'Europe/Paris',
        lat: 48.857,
        lon: 2.352,
        ts: T0,
        ob_time: '2026-11-11 10:00',
        temp: 11.6,
        app_temp: 9.9,
        dewpt: 8.5,
        rh: 81,
        slp: 1012.4,
        pres: 1004.1,
        wind_spd: 5.1,
        gust: 9.8,
        wind_dir: 225,
        vis: 23.5,
        clouds: 62,
        uv: 1.4,
        pod: 'd',
        sunrise: '06:58',
        sunset: '15:20',
        weather: { icon: 'c04d', code: 804, description: 'Overcast clouds' },
        ...patch,
      },
    ],
  };
}

export function dailyBody(patch = {}) {
  return {
    city_name: 'Paris',
    country_code: 'FR',
    timezone: 'Europe/Paris',
    lat: 48.857,
    lon: 2.352,
    data: Array.from({ length: 7 }, (_, i) => {
      const date = new Date(Date.parse('2026-11-11T00:00:00Z') + i * 86_400_000)
        .toISOString()
        .slice(0, 10);
      return {
        valid_date: date,
        ts: Date.parse(`${date}T00:00:00Z`) / 1000,
        max_temp: 13 + i,
        min_temp: 5,
        pop: 35,
        precip: 1.5,
        rh: 70,
        uv: 2,
        wind_spd: 4,
        wind_gust_spd: 9,
        wind_dir: 200,
        sunrise_ts: Date.parse(`${date}T06:58:00Z`) / 1000,
        sunset_ts: Date.parse(`${date}T15:20:00Z`) / 1000,
        weather: { icon: 's02d', code: i === 1 ? 601 : 802, description: 'x' },
        ...patch,
      };
    }),
  };
}

export function hourlyBody() {
  return {
    city_name: 'Paris',
    timezone: 'Europe/Paris',
    data: Array.from({ length: 26 }, (_, i) => ({
      ts: T0 + i * 3600,
      timestamp_utc: new Date((T0 + i * 3600) * 1000).toISOString().slice(0, 19),
      temp: 11 + i / 10,
      app_temp: 10,
      rh: 80,
      slp: 1012,
      wind_spd: 4,
      wind_gust_spd: 8,
      wind_dir: 220,
      clouds: 50,
      precip: i === 3 ? 4.2 : 0,
      pop: i === 3 ? 90 : 10,
      uv: 1,
      pod: i < 6 ? 'd' : 'n',
      weather: { icon: 'r03d', code: i === 3 ? 502 : 803, description: 'x' },
    })),
  };
}

export function alertsBody() {
  return {
    city_name: 'Paris',
    timezone: 'Europe/Paris',
    alerts: [
      {
        title: 'Severe Thunderstorm Warning',
        description: 'Strong storms in the afternoon.',
        severity: 'Warning',
        effective_utc: '2026-11-11T08:00:00',
        expires_utc: '2026-11-11T20:00:00',
        onset_utc: '2026-11-11T12:00:00',
        ends_utc: '2026-11-11T18:00:00',
        regions: [' Paris', 'Hauts-de-Seine'],
        uri: 'https://example.org/a-1',
      },
      {
        title: 'Wind Advisory',
        description: 'Gusts.',
        severity: 'Advisory',
        expires_utc: '2026-11-11T09:00:00',
        regions: ['Paris'],
      },
      { title: 'Special notice', severity: 'Statement' },
    ],
  };
}

export const json = (body, { status = 200, headers = {} } = {}) => ({
  status,
  body: typeof body === 'string' ? body : JSON.stringify(body),
  headers: {
    'content-type': 'application/json',
    date: 'Wed, 11 Nov 2026 10:00:00 GMT',
    ...headers,
  },
});

/** The documented error envelope of Weatherbit. */
export const apiError = (status, error = 'API key not valid, or not yet activated.') =>
  json({ error }, { status });

/** The default fake Weatherbit: every data set answers. */
export function weatherbit(call) {
  const path = call.url.pathname;
  if (path === '/v2.0/current') return json(currentBody());
  if (path === '/v2.0/forecast/daily') return json(dailyBody());
  if (path === '/v2.0/forecast/hourly') return json(hourlyBody());
  if (path === '/v2.0/alerts') return json(alertsBody());
  return json({ error: 'Not found' }, { status: 404 });
}

/**
 * Replace fetch: `handler(call)` returns `{ status, body, headers }`, throws,
 * or never resolves (the request then ends on its AbortSignal).
 */
export function installFetch(handler, clock) {
  const calls = [];
  const previous = setFetch(async (url, init) => {
    const call = { url: new URL(url), init, at: clock?.monotonic() };
    calls.push(call);
    const result = await Promise.race([
      handler(call),
      new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal.reason), { once: true });
      }),
    ]);
    const status = result.status ?? 200;
    return new Response(status === 204 ? null : (result.body ?? ''), {
      status,
      headers: result.headers ?? {},
    });
  });
  return { calls, restore: () => setFetch(previous) };
}

/**
 * A /data in memory; `broken`/`slow` make reads fail or hang; `failWrites`
 * makes writes fail; `hold` (a function returning a promise) delays each write.
 */
export function memoryFs(initial) {
  const files = new Map(initial ? [['/data/state.json', JSON.stringify(initial)]] : []);
  const fs = {
    files,
    reads: 0,
    writes: [],
    broken: false,
    slow: false,
    failWrites: false,
    hold: null,
    writeStarts: 0,
    async stat(path) {
      if (fs.slow) return new Promise(() => {});
      // broken: the read itself fails (and is counted)
      if (fs.broken) return { size: 0, isDirectory: () => false };
      if (!files.has(path)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return { size: files.get(path).length, isDirectory: () => false };
    },
    async readFile(path) {
      fs.reads += 1;
      if (fs.slow) return new Promise(() => {});
      if (fs.broken) throw Object.assign(new Error('EIO'), { code: 'EIO' });
      if (!files.has(path)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return files.get(path);
    },
    async writeFile(path, text) {
      fs.writeStarts += 1;
      if (fs.hold) await fs.hold();
      if (fs.failWrites) throw Object.assign(new Error('EROFS'), { code: 'EROFS' });
      fs.writes.push(text);
      files.set(path, text);
    },
    async rename(from, to) {
      files.set(to, files.get(from));
      files.delete(from);
    },
    state: () => JSON.parse(files.get('/data/state.json') ?? '{}'),
  };
  return fs;
}

export function memoryLogger() {
  const lines = [];
  const log =
    (level) =>
    (...args) =>
      lines.push(
        `${level} ${args.map((a) => (a instanceof Error ? a.stack : String(a))).join(' ')}`,
      );
  return { lines, info: log('info'), warn: log('warn'), error: log('error'), debug: log('debug') };
}
