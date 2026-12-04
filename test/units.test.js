// -----------------------------------------------------------------------------
// The pure parts: configuration, URLs, answers -> pivot, codes, budget, store.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WEATHER_CONDITIONS } from '@gladysassistant/integration-sdk';
import { Budget, RESERVE } from '../src/budget.js';
import { toAlertType, toCondition, toSeverity } from '../src/conditions.js';
import { normalizeConfig } from '../src/config.js';
import { BUDGET_WINDOW, BUCKET } from '../src/constants.js';
import {
  AnswerError,
  localNoon,
  parseAlerts,
  parseCurrent,
  parseDaily,
  parseHourly,
  toPivot,
} from '../src/pivot.js';
import { Store, UnreadableStateError } from '../src/store.js';
import { datasetUrl, isApiError, retryAfterMs } from '../src/weatherbit.js';
import { KEY, alertsBody, currentBody, dailyBody, hourlyBody } from './helpers/fixtures.js';

test('config: defaults, bounds, invalid fields named', () => {
  const ok = normalizeConfig({ api_key: ` ${KEY} ` });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.value.apiKey, KEY);
  assert.equal(ok.value.refreshMs, 60 * 60_000);
  assert.equal(ok.value.dailyBudget, 45);
  assert.equal(ok.value.hourly, false);
  assert.equal(ok.value.alerts, false);
  assert.equal(normalizeConfig({}).configured, false);
  const bad = normalizeConfig({
    api_key: `${KEY}&x=1`,
    refresh_minutes: 10,
    daily_budget: 2.5,
    hourly: 'yes',
    alerts: 1,
  });
  assert.deepEqual(bad.errors, ['api_key', 'refresh_minutes', 'daily_budget', 'hourly', 'alerts']);
  assert.equal(bad.value, null);
  assert.ok(!JSON.stringify(bad).includes(KEY));
  for (const key of ['a b'.repeat(10), `${KEY}\n`.repeat(2), 'short']) {
    assert.deepEqual(normalizeConfig({ api_key: key }).errors, ['api_key'], JSON.stringify(key));
  }
  assert.equal(normalizeConfig({ api_key: KEY, hourly: 'true' }).value.hourly, true);
});

test('URLs: metric, rounded, the key last; no units on alerts', () => {
  const point = { latitude: 48.85661, longitude: -2.35222, apiKey: KEY };
  const daily = new URL(datasetUrl('daily', point));
  assert.equal(daily.pathname, '/v2.0/forecast/daily');
  assert.equal(daily.searchParams.get('lat'), '48.857');
  assert.equal(daily.searchParams.get('lon'), '-2.352');
  assert.equal(daily.searchParams.get('days'), '7');
  assert.equal(daily.searchParams.get('units'), 'M');
  assert.equal(new URL(datasetUrl('hourly', point)).searchParams.get('hours'), '24');
  assert.equal(new URL(datasetUrl('alerts', point)).searchParams.get('units'), null);
});

test('Retry-After and the error envelope', () => {
  assert.equal(retryAfterMs('120'), 120_000);
  assert.equal(
    retryAfterMs('Wed, 11 Nov 2026 10:05:00 GMT', 'Wed, 11 Nov 2026 10:00:00 GMT'),
    300_000,
  );
  assert.equal(retryAfterMs('Wed, 11 Nov 2026 10:05:00 GMT', undefined), undefined);
  assert.equal(retryAfterMs('soon'), undefined);
  assert.equal(isApiError('{"error":"API key not valid"}'), true);
  assert.equal(isApiError('<html>403</html>'), false);
  assert.equal(isApiError('{"status":"x"}'), false);
});

test('answers: the envelope first, strict values', () => {
  assert.throws(() => parseCurrent('<html>'), AnswerError);
  assert.throws(() => parseCurrent('{"count":0}'), AnswerError);
  assert.throws(() => parseCurrent('{"data":[]}'), /without current weather/);
  assert.throws(() => parseCurrent('[1]'), AnswerError);
  assert.throws(() => parseAlerts('{"city_name":"x"}'), AnswerError);
  assert.deepEqual(parseAlerts('{"alerts":[]}'), []);
  const c = parseCurrent(JSON.stringify(currentBody({ ts: 'x', rh: 140, wind_dir: -5 })));
  assert.equal(c.asOf, '2026-11-11T10:00:00.000Z', 'ob_time when ts is unreadable');
  assert.equal(c.humidity, undefined);
  assert.equal(c.windDirection, undefined);
  assert.equal(parseHourly(JSON.stringify(hourlyBody())).length, 26);
  const days = parseDaily(JSON.stringify(dailyBody()));
  assert.equal(days.length, 7);
  const dup = dailyBody();
  dup.data.push({ ...dup.data[0] }, { valid_date: 'not-a-date', min_temp: 1, max_temp: 2 });
  assert.equal(parseDaily(JSON.stringify(dup)).length, 7);
  const a = parseAlerts(JSON.stringify(alertsBody()));
  assert.equal(a[0].regions, 'Paris, Hauts-de-Seine');
  assert.equal(a[0].start, '2026-11-11T12:00:00.000Z');
  assert.equal(a[2].severity, 'minor');
});

test('sentinel values of Weatherbit (-999, a pressure or visibility of 0) stay unknown', () => {
  assert.throws(() => parseCurrent(JSON.stringify(currentBody({ temp: -999 }))), AnswerError);
  const c = parseCurrent(
    JSON.stringify(
      currentBody({
        slp: 0,
        pres: 0,
        app_temp: -999,
        dewpt: -999,
        vis: 0,
        wind_spd: -999,
        uv: -999,
      }),
    ),
  );
  for (const field of ['pressure', 'apparent', 'dewPoint', 'visibility', 'windSpeed', 'uvIndex']) {
    assert.equal(c[field], undefined, field);
  }
  assert.equal(parseCurrent(JSON.stringify(currentBody({ slp: 0 }))).pressure, 1004.1);
  const hours = hourlyBody();
  hours.data[0].temp = -999;
  hours.data[1].slp = 0;
  const parsed = parseHourly(JSON.stringify(hours));
  assert.equal(parsed.length, hours.data.length - 1);
  assert.equal(parsed[0].pressure, undefined);
  const days = dailyBody();
  days.data[2].max_temp = -999;
  assert.equal(parseDaily(JSON.stringify(days)).length, days.data.length - 1);
});

test('local noon: east, west, the change of hour, and no readable zone', () => {
  assert.equal(localNoon('2026-11-11', 'Europe/Paris'), '2026-11-11T11:00:00.000Z');
  assert.equal(localNoon('2026-07-11', 'Europe/Paris'), '2026-07-11T10:00:00.000Z');
  assert.equal(localNoon('2026-03-29', 'Europe/Paris'), '2026-03-29T10:00:00.000Z');
  assert.equal(localNoon('2026-11-11', 'America/Los_Angeles'), '2026-11-11T20:00:00.000Z');
  assert.equal(localNoon('2026-11-11', 'Pacific/Auckland'), '2026-11-10T23:00:00.000Z');
  assert.equal(localNoon('2026-11-11', 'Mars/Base'), '2026-11-11T12:00:00.000Z');
  assert.equal(localNoon('2026-11-11', '../etc'), '2026-11-11T12:00:00.000Z');
  assert.equal(localNoon('2026-11-11', undefined), '2026-11-11T12:00:00.000Z');
});

test('pivot: past hours and days dropped; days without the forecast left out', () => {
  const current = parseCurrent(JSON.stringify(currentBody()));
  const daily = parseDaily(JSON.stringify(dailyBody()));
  const hourly = parseHourly(JSON.stringify(hourlyBody()));
  const later = Date.parse('2026-11-12T05:30:00Z');
  const p = toPivot({ current, daily, hourly, alerts: null }, { units: 'metric', nowMs: later });
  assert.equal(p.hours[0].datetime, '2026-11-12T05:00:00.000Z');
  assert.equal(p.days[0].datetime, '2026-11-12T11:00:00.000Z');
  assert.ok(!('alerts' in p));
  const bare = toPivot({ current, daily: null, hourly: null, alerts: null }, { nowMs: later });
  assert.ok(!('days' in bare) && !('hours' in bare) && !('sunrise' in bare));
});

test('codes: every documented code has a pivot condition the SDK knows', () => {
  const known = new Set(Object.values(WEATHER_CONDITIONS));
  for (const code of [200, 233, 300, 500, 502, 511, 522, 600, 610, 623, 700, 731, 751, 800, 804]) {
    assert.ok(known.has(toCondition(code)), String(code));
    assert.notEqual(toCondition(code), 'unknown', String(code));
  }
  assert.equal(toCondition(900), 'unknown');
  assert.equal(toCondition('800'), 'unknown');
  assert.equal(toCondition(999), 'unknown');
  assert.equal(toCondition(Object.prototype.constructor), 'unknown');
  assert.equal(toSeverity('Warning'), 'severe');
  assert.equal(toSeverity('watch'), 'moderate');
  assert.equal(toSeverity('Advisory'), 'minor');
  assert.equal(toSeverity('__proto__'), 'minor');
  assert.equal(toAlertType('Avis de canicule'), 'heat');
  assert.equal(toAlertType('Wind Chill Advisory'), 'cold');
  assert.equal(toAlertType('Special notice'), undefined);
});

test('budget: never below the calls of any 24 hours; future dates count from now', () => {
  const b = new Budget();
  for (let i = 0; i < 5; i += 1) b.add(1000 + i * 60_000);
  assert.equal(b.count(10 * 60_000), 5);
  assert.equal(b.allows(10 * 60_000, 5), false);
  assert.equal(b.allows(10 * 60_000, 6), true);
  assert.ok(b.freeIn(10 * 60_000) > BUDGET_WINDOW);
  // the bucket opened at t=1000 counts until every call in it is 24 h old
  assert.equal(b.count(1000 + BUDGET_WINDOW + 4 * 60_000), 5);
  assert.equal(b.count(1000 + BUDGET_WINDOW + BUCKET), 0);

  const wall = Date.parse('2026-11-11T10:00:00Z');
  const back = Budget.from(
    {
      buckets: [
        { startWall: wall + 5 * 3600_000, n: 7 },
        { startWall: wall - 30 * 3600_000, n: 9 },
      ],
    },
    0,
    wall,
  );
  assert.equal(back.count(0), 7, 'a future start counts from now, an old one is gone');
  assert.equal(back.count(BUDGET_WINDOW + BUCKET - 1), 7);
  const round = Budget.from(back.toJSON(0, wall), 500, wall + 500);
  assert.equal(round.count(500), 7);
  assert.equal(back.count(BUDGET_WINDOW + BUCKET), 0, 'a future start frees one window from now');
  const decade = Budget.from(
    { buckets: [{ startWall: wall + 10 * 365 * 86_400_000, n: 3 }] },
    0,
    wall,
  );
  assert.equal(decade.count(BUDGET_WINDOW + BUCKET), 0, 'a clock set back never blocks for good');

  for (const raw of [false, 'x', { buckets: 'x' }, { buckets: [{ startWall: 'x', n: 2 }] }]) {
    const s = Budget.from(raw, 0, wall);
    for (let i = 0; i < RESERVE; i += 1) {
      assert.equal(s.allows(i, 45), true, JSON.stringify(raw));
      s.add(i);
    }
    assert.equal(s.allows(RESERVE, 45), false, JSON.stringify(raw));
    const kept = Budget.from(s.toJSON(10, wall), 0, wall + 10);
    assert.equal(kept.allows(0, 45), false, 'the reserve survives a restart');
  }
  assert.equal(Budget.from(undefined, 0, wall).allows(0, 45), true, 'a new /data');
});

test('store: missing = null; unreadable, too large, truncated = an error', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'weatherbit-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new Store({ dir });
  assert.equal(await store.read(), null);
  await store.save({ a: 1 });
  assert.deepEqual(await store.read(), { a: 1 });
  await writeFile(join(dir, 'state.json'), '{"a":');
  await assert.rejects(store.read(), UnreadableStateError);
  await writeFile(join(dir, 'state.json'), `"${'x'.repeat(1_000_001)}"`);
  await assert.rejects(store.read(), /too large/);
  await writeFile(join(dir, 'state.json'), '[1]');
  await assert.rejects(store.read(), UnreadableStateError);

  const sub = join(dir, 'sub');
  await mkdir(join(sub, 'state.json'), { recursive: true });
  await assert.rejects(new Store({ dir: sub }).read(), /EISDIR/);

  for (const code of ['EACCES', 'EIO']) {
    const fail = async () => {
      throw Object.assign(new Error(code), { code });
    };
    const file = { size: 10, isDirectory: () => false };
    await assert.rejects(
      new Store({ dir, fs: { stat: fail, readFile: fail } }).read(),
      new RegExp(code),
    );
    await assert.rejects(
      new Store({ dir, fs: { stat: async () => file, readFile: fail } }).read(),
      new RegExp(code),
    );
  }
  // A file over 1 MB is refused from its size, never read.
  let reads = 0;
  const huge = {
    stat: async () => ({ size: 50_000_000, isDirectory: () => false }),
    readFile: async () => {
      reads += 1;
      return '{}';
    },
  };
  await assert.rejects(new Store({ dir, fs: huge }).read(), /too large/);
  assert.equal(reads, 0);
  const failing = new Store({
    dir,
    fs: {
      writeFile: async () => {
        throw Object.assign(new Error('EROFS'), { code: 'EROFS' });
      },
    },
  });
  await assert.rejects(failing.save({ a: 1 }), /EROFS/);
  await failing.flush();
});

test('store: a hanging write keeps one write waiting, the newest state, never a queue', async () => {
  const written = [];
  let release;
  let started = 0;
  const fs = {
    writeFile: async (path, text) => {
      started += 1;
      if (started === 1) await new Promise((resolve) => (release = resolve));
      written.push(text);
    },
    rename: async () => {},
  };
  const store = new Store({ dir: '/nowhere', fs });
  const first = store.save({ n: 0 });
  await new Promise((resolve) => setImmediate(resolve)); // the first write runs and hangs
  const later = [];
  for (let n = 1; n <= 1000; n += 1) later.push(store.save({ n }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(started, 1);
  release();
  await first;
  await Promise.all(later);
  assert.deepEqual(written, ['{"n":0}', '{"n":1000}']);
  await store.flush();
});
