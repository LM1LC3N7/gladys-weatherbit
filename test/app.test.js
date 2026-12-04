// -----------------------------------------------------------------------------
// The integration against the SDK's fake Gladys, a fake Weatherbit, a memory
// /data and a clock that advances.
// -----------------------------------------------------------------------------

import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { WeatherbitApp, refusalMarks } from '../src/app.js';
import { ACTIONS, CALL_GAP, MAX_CACHE_ENTRIES } from '../src/constants.js';
import { Store } from '../src/store.js';
import { testClock } from './helpers/clock.js';
import {
  CONFIG,
  HOME,
  KEY,
  KEY_2,
  REQUEST,
  apiError,
  currentBody,
  installFetch,
  json,
  makeKey,
  memoryFs,
  memoryLogger,
  weatherbit,
} from './helpers/fixtures.js';

const MIN = 60_000;
const HOUR = 3600_000;
let fake;
const apps = [];
afterEach(async () => {
  fake?.restore();
  // stop() may wait for /data on the test clock (at most about 1 s): drive it.
  for (const { app, clock } of apps.splice(0)) await drive(clock, app.stop(), { total: 5_000 });
});

async function setup({
  config = CONFIG,
  initial,
  fs,
  houses = [HOME],
  handler,
  clock,
  autoStart = true,
  lateBy = 0,
} = {}) {
  clock ??= testClock();
  // Timers late under load: every timer fires `lateBy` ms after its time.
  const timers = lateBy
    ? {
        setTimeout: (fn, ms) => clock.timers.setTimeout(fn, (ms ?? 0) + lateBy),
        clearTimeout: (id) => clock.timers.clearTimeout(id),
      }
    : clock.timers;
  fs ??= memoryFs(initial);
  const state = { handler: handler ?? weatherbit };
  fake?.restore();
  fake = installFetch((call) => state.handler(call), clock);
  const gladys = createFakeGladys({ selector: 'weatherbit', config, houses });
  const logger = memoryLogger();
  const app = new WeatherbitApp({
    gladys,
    logger,
    now: clock.now,
    monotonic: clock.monotonic,
    timers,
    store: new Store({ fs }),
  });
  apps.push({ app, clock });
  gladys.onWeatherGet((options) => app.getWeather(options));
  gladys.onAction(ACTIONS.TEST, () => app.testConnection());
  await gladys.connect();
  if (autoStart) await app.onConnected();
  await clock.settle();
  return { app, gladys, clock, fs, logger, state };
}

/** Run `promise` while the clock moves in small steps (the spacing waits on it). */
async function drive(clock, promise, { total = 20_000, step = 100 } = {}) {
  let done = false;
  const result = promise.finally(() => {
    done = true;
  });
  for (let t = 0; t < total && !done; t += step) await clock.advance(step);
  return result;
}

const ask = (ctx, request = REQUEST) => drive(ctx.clock, ctx.gladys.fake.weatherGet(request));
const paths = () => fake.calls.map((c) => c.url.pathname.replace('/v2.0', ''));
// The status leaves through the host API: let it arrive.
const status = async (gladys) => {
  await new Promise((resolve) => setTimeout(resolve, 20));
  return gladys.fake.connectionStatus;
};
const everything = (ctx) =>
  [
    ctx.logger.lines.join('\n'),
    JSON.stringify(ctx.gladys.fake.connectionStatuses),
    [...ctx.fs.files.values()].join('\n'),
    ctx.fs.writes.join('\n'),
  ].join('\n');

test('not configured: nothing sent, the status says what to enter', async () => {
  const ctx = await setup({ config: {} });
  const ack = await ask(ctx);
  assert.equal(ack.success, false);
  assert.equal(fake.calls.length, 0);
  const s = await status(ctx.gladys);
  assert.equal(s.connected, false);
  assert.match(s.message.en, /Enter the API key/);
});

test('an invalid key is named, never repeated; nothing sent', async () => {
  const bad = `${KEY.slice(0, 20)} x\n`;
  const ctx = await setup({ config: { api_key: bad, refresh_minutes: '5' } });
  const ack = await ask(ctx);
  assert.equal(ack.success, false);
  assert.equal(fake.calls.length, 0);
  assert.match((await status(ctx.gladys)).message.en, /API key, refresh interval/);
  assert.ok(!everything(ctx).includes(KEY.slice(0, 20)));
});

test('free plan: current then daily, spaced, metric, key only in the query', async () => {
  const ctx = await setup();
  const ack = await ask(ctx);
  assert.equal(ack.success, true, ack.error);
  const w = ack.data.weather;
  assert.equal(w.temperature, 11.6);
  assert.equal(w.weather, 'cloud');
  assert.equal(w.datetime, '2026-11-11T10:00:00.000Z');
  assert.equal(w.humidity, 81);
  assert.equal(w.cloud_cover, 62);
  assert.equal(w.wind_speed, 5.1);
  assert.equal(w.wind_gust, 9.8);
  assert.equal(w.pressure, 1012.4);
  assert.equal(w.visibility, 23.5);
  assert.equal(w.is_day, true);
  assert.equal(w.sunrise, '2026-11-11T06:58:00.000Z');
  assert.equal(w.days.length, 7);
  // noon in Paris (UTC+1 in November)
  assert.equal(w.days[0].datetime, '2026-11-11T11:00:00.000Z');
  assert.equal(w.days[1].weather, 'snow');
  assert.equal(w.days[0].precipitation_probability, 35);
  assert.ok(!('hours' in w) && !('alerts' in w));

  assert.deepEqual(paths(), ['/current', '/forecast/daily']);
  const [current, daily] = fake.calls;
  assert.equal(current.url.origin, 'https://api.weatherbit.io');
  assert.equal(current.url.searchParams.get('lat'), '48.857');
  assert.equal(current.url.searchParams.get('lon'), '2.352');
  assert.equal(current.url.searchParams.get('units'), 'M');
  assert.equal(current.url.searchParams.get('key'), KEY);
  assert.equal(current.url.searchParams.get('lang'), null);
  assert.equal(daily.url.searchParams.get('days'), '7');
  assert.ok(daily.at - current.at >= CALL_GAP, `gap ${daily.at - current.at}`);
  assert.equal(current.init.redirect, 'manual');
  assert.match(current.init.headers['User-Agent'], /^gladys-weatherbit\/\d+\.\d+\.\d+ \(\+https/);
  assert.equal((await status(ctx.gladys)).connected, true);
  assert.ok(!everything(ctx).includes(KEY), 'the key never leaves for a log or /data');
});

test('US units: °F, mph, inches, miles', async () => {
  const ctx = await setup();
  const ack = await ask(ctx, { ...REQUEST, units: 'us' });
  const w = ack.data.weather;
  assert.equal(w.temperature, 52.9);
  assert.equal(w.wind_speed, 11.4);
  assert.equal(w.visibility, 14.6);
  assert.equal(w.days[0].precipitation, 0.06);
  assert.equal(w.days[0].temperature_max, 55.4);
});

test('the copies: current once per interval, forecast every 3 hours', async () => {
  const ctx = await setup();
  await ask(ctx);
  await ask(ctx);
  assert.equal(fake.calls.length, 2);
  await ctx.clock.advance(60 * MIN);
  await ask(ctx);
  assert.deepEqual(paths().slice(2), ['/current']);
  await ctx.clock.advance(2 * HOUR);
  await ask(ctx);
  assert.deepEqual(paths().slice(3), ['/current', '/forecast/daily']);
});

test('two requests at once share the same calls', async () => {
  const ctx = await setup();
  const [a, b] = await drive(
    ctx.clock,
    Promise.all([ctx.gladys.fake.weatherGet(REQUEST), ctx.gladys.fake.weatherGet(REQUEST)]),
  );
  assert.equal(a.success && b.success, true);
  assert.equal(fake.calls.length, 2);
});

test('paid extras: hourly and alerts; expired alert dropped against the Date header', async () => {
  const ctx = await setup({ config: { ...CONFIG, hourly: true, alerts: true } });
  const ack = await ask(ctx);
  assert.equal(ack.success, true, ack.error);
  assert.deepEqual(paths(), ['/current', '/forecast/daily', '/forecast/hourly', '/alerts']);
  for (let i = 1; i < fake.calls.length; i += 1) {
    assert.ok(fake.calls[i].at - fake.calls[i - 1].at >= CALL_GAP);
  }
  const w = ack.data.weather;
  assert.equal(w.hours.length, 24);
  assert.equal(w.hours[3].weather, 'pouring');
  assert.equal(w.hours[3].precipitation, 4.2);
  assert.equal(w.hours[3].precipitation_probability, 90);
  assert.equal(w.hours[7].is_day, false);
  assert.deepEqual(
    w.alerts.map((a) => [a.severity, a.type ?? null, a.event]),
    [
      ['severe', 'thunderstorm', 'Severe Thunderstorm Warning'],
      ['minor', null, 'Special notice'],
    ],
  );
  assert.equal(w.alerts[0].start, '2026-11-11T12:00:00.000Z');
  assert.match(w.alerts[0].description, /^Paris, Hauts-de-Seine\n\nStrong storms/);
});

test('403 on an extra: never a refusal, held 24 hours, the weather still answers', async () => {
  const ctx = await setup({
    config: { ...CONFIG, hourly: true },
    handler: (call) =>
      call.url.pathname.endsWith('/hourly')
        ? apiError(403, 'Your API key does not allow access to this endpoint.')
        : weatherbit(call),
  });
  const ack = await ask(ctx);
  assert.equal(ack.success, true, ack.error);
  assert.ok(!('hours' in ack.data.weather));
  const s = await status(ctx.gladys);
  assert.equal(s.connected, true);
  assert.match(s.message.en, /Not in your plan: hourly forecast/);
  assert.equal(ctx.fs.state().refused, null);
  await ctx.clock.advance(3 * HOUR);
  await ask(ctx);
  assert.equal(paths().filter((p) => p.endsWith('/hourly')).length, 1);
  await ctx.clock.advance(21 * HOUR);
  await ask(ctx);
  assert.equal(paths().filter((p) => p.endsWith('/hourly')).length, 2);
});

test('a 5xx on the forecast pauses nothing, held one forecast interval; the current goes on', async () => {
  const ctx = await setup({
    handler: (call) =>
      call.url.pathname.endsWith('/daily') ? json('oops', { status: 503 }) : weatherbit(call),
  });
  const ack = await ask(ctx);
  assert.equal(ack.success, true);
  assert.ok(!('days' in ack.data.weather));
  assert.equal(ctx.app.pause, null);
  await ctx.clock.advance(60 * MIN);
  await ask(ctx);
  assert.deepEqual(paths(), ['/current', '/forecast/daily', '/current']);
  await ctx.clock.advance(2 * HOUR);
  ctx.state.handler = weatherbit;
  const ok = await ask(ctx);
  assert.equal(ok.data.weather.days.length, 7, 'asked again after one forecast interval');
});

test('the key refused twice in a row: never sent again on its own; a new key is tried', async () => {
  const ctx = await setup({ handler: () => apiError(403) });
  const ack = await ask(ctx);
  assert.equal(ack.success, false);
  assert.equal(fake.calls.length, 2);
  assert.ok(fake.calls[1].at - fake.calls[0].at >= CALL_GAP);
  const s = await status(ctx.gladys);
  assert.equal(s.connected, false);
  assert.match(s.message.en, /refused this API key twice/);
  const marks = ctx.fs.state().refused;
  assert.match(marks.a, /^[0-9a-f]{2}$/);
  assert.match(marks.b, /^[0-9a-f]{2}$/);
  await ctx.clock.advance(5 * HOUR);
  await ask(ctx);
  assert.equal(fake.calls.length, 2);
  ctx.state.handler = weatherbit;
  await ctx.app.start({ api_key: KEY_2 });
  const ok = await ask(ctx);
  assert.equal(ok.success, true);
  assert.equal(fake.calls[2].url.searchParams.get('key'), KEY_2);
  assert.equal(ctx.fs.state().refused, null);
});

test('a 403 page that is not Weatherbit (proxy) is a pause, not a refusal', async () => {
  const ctx = await setup({
    handler: () => ({ status: 403, body: '<html>denied</html>', headers: {} }),
  });
  await ask(ctx);
  assert.equal(fake.calls.length, 1);
  assert.equal(ctx.fs.state().refused, null);
  assert.equal(ctx.app.pause.kind, 'error');
});

test('after a restart: the refused key stays refused, another key is tried', async () => {
  const salt = '0123456789abcdef0123456789abcdef';
  const keyId = (k) => createHash('sha256').update(k).digest('hex');
  const initial = {
    version: 1,
    salt,
    refused: refusalMarks(salt, keyId(KEY)),
    calls: { buckets: [] },
  };
  const ctx = await setup({ initial });
  await ask(ctx);
  assert.equal(fake.calls.length, 0);
  // A key whose first mark coincides (but not the second) is tried.
  let other;
  for (let i = 0; i < 5000 && !other; i += 1) {
    const k = makeKey(i.toString(16).padStart(4, '0'));
    const m = refusalMarks(salt, keyId(k));
    if (m.a === initial.refused.a && m.b !== initial.refused.b) other = k;
  }
  assert.ok(other, 'a key with one coinciding mark');
  await ctx.app.start({ api_key: other });
  const ack = await ask(ctx);
  assert.equal(ack.success, true);
});

test('while running, a new key is tried even when both marks coincide', async () => {
  const ctx = await setup({ handler: () => apiError(401) });
  await ask(ctx);
  assert.equal(fake.calls.length, 2);
  const app = ctx.app;
  // Forge the worst case: the marks of /data are those of the new key.
  app.state.refused = refusalMarks(
    app.state.salt,
    createHash('sha256').update(KEY_2).digest('hex'),
  );
  ctx.state.handler = weatherbit;
  await app.start({ api_key: KEY_2 });
  const ack = await ask(ctx);
  assert.equal(ack.success, true);
});

test('the test button lifts a refusal; once per 30 s; falls back without a house', async () => {
  const ctx = await setup({ handler: () => apiError(403), houses: [] });
  await ask(ctx);
  ctx.state.handler = weatherbit;
  const ack = await drive(ctx.clock, ctx.gladys.fake.action(ACTIONS.TEST));
  const text = ack.data?.message ?? ack.data ?? ack.message;
  assert.match(JSON.stringify(text), /accepted the API key/);
  assert.equal(fake.calls.at(-1).url.searchParams.get('lat'), '51.477');
  assert.equal(ctx.fs.state().refused, null);
  const again = await drive(ctx.clock, ctx.gladys.fake.action(ACTIONS.TEST));
  assert.match(JSON.stringify(again), /less than 30 s/);
});

test('429: Retry-After kept across a restart; the copy is served meanwhile', async () => {
  const ctx = await setup();
  await ask(ctx);
  await ctx.clock.advance(60 * MIN);
  ctx.state.handler = () =>
    json({ error: 'Rate limit exceeded' }, { status: 429, headers: { 'retry-after': '7200' } });
  const ack = await ask(ctx);
  assert.equal(ack.success, true, 'the copy under 2 hours is served');
  assert.equal(ctx.app.pause.kind, '429');
  assert.match((await status(ctx.gladys)).message.en, /HTTP 429\): next request in 2 h/);
  // restart on the same /data
  const again = await setup({ fs: ctx.fs, clock: ctx.clock });
  await ask(again);
  assert.equal(fake.calls.length, 0, 'nothing sent during the pause');
  await ctx.clock.advance(2 * HOUR);
  again.state.handler = weatherbit;
  const ok = await ask(again);
  assert.equal(ok.success, true);
  assert.equal(fake.calls.length, 2);
});

test('429 without Retry-After: 15 minutes, doubled', async () => {
  const ctx = await setup({ handler: () => json({ error: 'x' }, { status: 429 }) });
  await ask(ctx);
  const first = ctx.app.pause.untilMono - ctx.clock.monotonic();
  assert.ok(first > 14 * MIN && first <= 15 * MIN, first);
  await ctx.clock.advance(16 * MIN);
  await ask(ctx);
  const second = ctx.app.pause.untilMono - ctx.clock.monotonic();
  assert.ok(second > 29 * MIN && second <= 30 * MIN, second);
});

test('a copy older than 2 hours is never served', async () => {
  const ctx = await setup();
  await ask(ctx);
  await ctx.clock.advance(60 * MIN);
  ctx.state.handler = () => json('down', { status: 502 });
  assert.equal((await ask(ctx)).success, true);
  await ctx.clock.advance(61 * MIN);
  assert.equal((await ask(ctx)).success, false);
});

test('the daily budget: counted before sending, kept across a restart, freed after 24 h', async () => {
  const config = { ...CONFIG, daily_budget: 5, refresh_minutes: 30 };
  const ctx = await setup({ config });
  for (let i = 0; i < 4; i += 1) {
    await ask(ctx);
    await ctx.clock.advance(30 * MIN);
  }
  // 2 + 1 + 1 (+ the forecast at 3 h, not yet) = 4, then 1 more: 5
  await ask(ctx);
  assert.equal(fake.calls.length, 5);
  await ctx.clock.advance(30 * MIN);
  await ask(ctx);
  assert.equal(fake.calls.length, 5);
  assert.match((await status(ctx.gladys)).message.en, /Daily budget reached \(5 calls/);
  const again = await setup({ fs: ctx.fs, clock: ctx.clock, config });
  await ask(again);
  assert.equal(fake.calls.length, 0);
  await ctx.clock.advance(24 * HOUR);
  await ask(again);
  assert.ok(fake.calls.length >= 1);
});

test('an unreadable count in /data is never zero: a reserve of 2 calls', async () => {
  const ctx = await setup({
    initial: { version: 1, salt: '0123456789abcdef0123456789abcdef', calls: 'garbage' },
    config: { ...CONFIG, refresh_minutes: 30 },
  });
  await ask(ctx);
  assert.equal(fake.calls.length, 2);
  await ctx.clock.advance(30 * MIN);
  await ask(ctx);
  assert.equal(fake.calls.length, 2);
  assert.match((await status(ctx.gladys)).message.en, /Daily budget reached/);
});

test('/data unreadable: nothing sent, read again; slow /data never holds a request', async () => {
  const fs = memoryFs();
  fs.broken = true;
  const ctx = await setup({ fs });
  const ack = await ask(ctx);
  assert.equal(ack.success, false);
  assert.equal(fake.calls.length, 0);
  assert.match((await status(ctx.gladys)).message.en, /unreadable/);
  fs.broken = false;
  await ctx.clock.advance(10_000);
  assert.equal((await ask(ctx)).success, true);

  const slow = memoryFs();
  slow.slow = true;
  const other = await setup({ fs: slow, autoStart: false });
  await drive(other.clock, other.app.onConnected());
  const started = other.clock.monotonic();
  const late = await ask(other);
  assert.equal(late.success, false);
  assert.ok(other.clock.monotonic() - started < 13_000);
});

test('getConfig failing in connected: retried, spaced, then the integration starts', async () => {
  const ctx = await setup({ autoStart: false });
  let fail = 1;
  const getConfig = ctx.gladys.getConfig.bind(ctx.gladys);
  ctx.gladys.getConfig = async () => {
    if (fail-- > 0) throw new Error('down');
    return getConfig();
  };
  await ctx.app.onConnected();
  assert.match((await status(ctx.gladys)).message.en, /new try in 5 s/);
  await ctx.clock.advance(5_000);
  await ctx.clock.settle();
  assert.equal((await ask(ctx)).success, true);
});

test('an answer too large or late is a pause, never a refusal', async () => {
  const ctx = await setup({ handler: () => json('x'.repeat(1_100_000)) });
  assert.equal((await ask(ctx)).success, false);
  assert.equal(ctx.app.pause.reason, 'answer too large');
  assert.equal(ctx.app.state.refused, null);
});

test('204 / 400 on the current conditions: this location held, no pause', async () => {
  const ctx = await setup({ handler: () => ({ status: 204, body: '' }) });
  const ack = await ask(ctx);
  assert.equal(ack.success, false);
  assert.equal(ctx.app.pause, null);
  assert.equal(fake.calls.length, 1);
  await ask(ctx);
  assert.equal(fake.calls.length, 1, 'held for one interval');
  ctx.state.handler = weatherbit;
  const other = await ask(ctx, { ...REQUEST, latitude: 45.76 });
  assert.equal(other.success, true);
});

test('a value missing or text is left out, never 0', async () => {
  const ctx = await setup({
    handler: (call) =>
      call.url.pathname.endsWith('/current')
        ? json(currentBody({ rh: null, uv: 'n/a', clouds: '', gust: undefined, vis: -1 }))
        : weatherbit(call),
  });
  const w = (await ask(ctx)).data.weather;
  for (const field of ['humidity', 'uv_index', 'cloud_cover', 'wind_gust', 'visibility']) {
    assert.ok(!(field in w), field);
  }
});

test('stop() ends a spacing wait: nothing leaves after it', async () => {
  const ctx = await setup();
  const pending = ctx.gladys.fake.weatherGet(REQUEST);
  // let the first call leave, then stop while the second waits its gap
  for (let i = 0; i < 20 && fake.calls.length < 1; i += 1) await ctx.clock.advance(10);
  assert.equal(fake.calls.length, 1);
  const writes = ctx.fs.writeStarts;
  await ctx.app.stop();
  await ctx.clock.settle();
  assert.equal(ctx.clock.pending.size, 0, 'the spacing wait is cut, not left to run');
  await ctx.clock.advance(5_000);
  await pending;
  assert.equal(fake.calls.length, 1);
  assert.equal(ctx.clock.pending.size, 0);
  assert.equal(ctx.app.state.budget.count(ctx.clock.monotonic()), 1, 'nothing counted after stop');
  assert.equal(ctx.fs.writeStarts, writes, 'nothing written after stop');
});

test('timers late under load: no call leaves with less than 1.5 s before Gladys gives up', async () => {
  const ctx = await setup({ lateBy: 11_000 });
  const ack = await drive(ctx.clock, ctx.gladys.fake.weatherGet(REQUEST), { total: 40_000 });
  assert.equal(ack.success, true, 'the current conditions are answered');
  assert.deepEqual(paths(), ['/current']);
  assert.equal(ctx.app.state.budget.count(ctx.clock.monotonic()), 1, 'nothing counted either');
  await ctx.clock.settle();
  assert.equal(onDisk(ctx.fs), 1, 'nor written in /data');
});

test('one call at a time: a slow answer holds the next location back', async () => {
  let open = 0;
  let most = 0;
  const ctx = await setup({
    handler: async (call) => {
      open += 1;
      most = Math.max(most, open);
      if (call.url.pathname.endsWith('/current')) {
        await new Promise((resolve) => ctx.clock.timers.setTimeout(resolve, 3_000));
      }
      open -= 1;
      return weatherbit(call);
    },
  });
  const [a, b] = await drive(
    ctx.clock,
    Promise.all([
      ctx.gladys.fake.weatherGet(REQUEST),
      ctx.gladys.fake.weatherGet({ ...REQUEST, latitude: 45.76 }),
    ]),
  );
  assert.equal(a.success, true);
  assert.equal(b.success, true);
  assert.equal(most, 1);
  for (let i = 1; i < fake.calls.length; i += 1) {
    assert.ok(fake.calls[i].at - fake.calls[i - 1].at >= CALL_GAP);
  }
});

test('the copies survive a restart (no call inside the interval), never from the future', async () => {
  const ctx = await setup();
  await ask(ctx);
  const again = await setup({ fs: ctx.fs, clock: ctx.clock });
  assert.equal((await ask(again)).success, true);
  assert.equal(fake.calls.length, 0);
  const saved = ctx.fs.state();
  assert.ok(!JSON.stringify(saved).includes('48.85'), 'no coordinates in /data');
  saved.cache[0].current.fetchedWall += 10 * HOUR;
  const future = await setup({ initial: saved });
  await ask(future);
  assert.equal(paths()[0], '/current');
});

// --- /data that cannot be written, stop(), key change, bounds (review r1) -----

const RATE_LIMITED = () =>
  json({ error: 'Rate limit exceeded' }, { status: 429, headers: { 'retry-after': '7200' } });
const near = (i) => ({ ...REQUEST, latitude: 40 + i / 100 });
const onDisk = (fs) => fs.state().calls.buckets.reduce((sum, b) => sum + b.n, 0);

test('/data not writable: 2 calls of reserve, then none; 40 restarts never add a call', async () => {
  const config = { ...CONFIG, refresh_minutes: 30 };
  const ctx = await setup({ config });
  await ask(ctx);
  let sent = fake.calls.length;
  assert.equal(sent, 2);
  ctx.fs.failWrites = true;
  for (let i = 0; i < 3; i += 1) await ask(ctx, near(i));
  sent += fake.calls.length - 2;
  assert.equal(sent, 4, 'the reserve: 2 calls');
  assert.match((await status(ctx.gladys)).message.en, /reserve of 2 calls is used/);
  let last = ctx;
  for (let i = 0; i < 40; i += 1) {
    await last.app.stop();
    await ctx.clock.advance(1_000);
    last = await setup({ fs: ctx.fs, clock: ctx.clock, config });
    await ask(last, near(i));
    sent += fake.calls.length;
  }
  assert.equal(sent, 4, 'a restart on a /data that cannot be written sends nothing');
  assert.ok(sent <= 45);
  assert.match(
    (await status(last.gladys)).message.en,
    /cannot be written: the calls cannot be counted/,
  );
  // The writes work again: the count is written, then the call leaves.
  ctx.fs.failWrites = false;
  assert.equal((await ask(last, near(99))).success, true);
  assert.equal(onDisk(ctx.fs), 2 + fake.calls.length);
});

test('429 then restarts while /data cannot be written: no call before the end of the pause', async () => {
  const ctx = await setup();
  await ask(ctx);
  await ctx.clock.advance(61 * MIN);
  ctx.fs.failWrites = true;
  ctx.state.handler = RATE_LIMITED;
  await ask(ctx);
  assert.equal(fake.calls.length, 3);
  assert.equal(ctx.app.pause.kind, '429');
  let sent = 0;
  let last;
  for (let i = 0; i < 5; i += 1) {
    await ctx.clock.advance(MIN);
    last = await setup({ fs: ctx.fs, clock: ctx.clock });
    await ask(last);
    sent += fake.calls.length;
  }
  assert.equal(sent, 0, 'the copy is due, yet nothing leaves');
  ctx.fs.failWrites = false;
  await ctx.clock.advance(2 * HOUR);
  assert.equal((await ask(last)).success, true);
});

test('a write slower than 1 s is a failed one: the reserve, lifted once a write lands', async () => {
  const config = { ...CONFIG, refresh_minutes: 30 };
  const ctx = await setup({ config });
  await ask(ctx);
  const held = [];
  ctx.fs.hold = () => new Promise((resolve) => held.push(resolve));
  for (let i = 0; i < 3; i += 1) {
    await ctx.clock.advance(30 * MIN);
    await ask(ctx);
  }
  assert.equal(fake.calls.length, 4, 'the reserve: 2 calls');
  assert.match((await status(ctx.gladys)).message.en, /reserve of 2 calls is used/);
  ctx.fs.hold = null;
  for (const resolve of held.splice(0)) resolve();
  await ctx.clock.settle();
  assert.equal(ctx.app.writeReserve, null);
  await ctx.clock.advance(30 * MIN);
  await ask(ctx);
  assert.equal(fake.calls.length, 5);
  assert.equal(onDisk(ctx.fs), 5);
});

test('the count is on disk before the first byte of each call', async () => {
  const fs = memoryFs();
  const seen = [];
  const ctx = await setup({
    fs,
    handler: (call) => {
      seen.push(onDisk(fs));
      return weatherbit(call);
    },
  });
  fs.hold = () => new Promise((resolve) => ctx.clock.timers.setTimeout(resolve, 300));
  await ask(ctx);
  assert.deepEqual(seen, [1, 2]);
});

test('a slow write leaving too little time: nothing sent, nothing counted', async () => {
  const clock = testClock();
  const ctx = await setup({
    clock,
    handler: async (call) => {
      if (call.url.pathname.endsWith('/current')) {
        await new Promise((resolve) => clock.timers.setTimeout(resolve, 10_800));
      }
      return weatherbit(call);
    },
  });
  ctx.fs.hold = () => new Promise((resolve) => clock.timers.setTimeout(resolve, 400));
  const ack = await ask(ctx);
  assert.equal(ack.success, true);
  assert.deepEqual(paths(), ['/current']);
  assert.equal(ctx.app.state.budget.count(clock.monotonic()), 1);
});

test('another key asks again the data sets outside the plan of the old one', async () => {
  const ctx = await setup({
    handler: (call) =>
      call.url.pathname.endsWith('/forecast/daily') ? apiError(403) : weatherbit(call),
  });
  await ask(ctx);
  assert.deepEqual(paths(), ['/current', '/forecast/daily']);
  ctx.state.handler = weatherbit;
  await ask(ctx);
  assert.equal(fake.calls.length, 2, 'held 24 hours for this key');
  await ctx.app.start({ api_key: KEY_2 });
  await ask(ctx);
  assert.deepEqual(paths().slice(2), ['/forecast/daily']);
});

test('the copies are bounded: the oldest location goes first', async () => {
  const ctx = await setup();
  for (let i = 0; i < MAX_CACHE_ENTRIES; i += 1) ctx.app.cache.set(`old${i}`, {});
  await ask(ctx);
  assert.equal(ctx.app.cache.size, MAX_CACHE_ENTRIES);
  assert.ok(!ctx.app.cache.has('old0'));
  assert.ok(ctx.app.cache.has(`old${MAX_CACHE_ENTRIES - 1}`));
});

test('a start overtaken by stop() changes and writes nothing', async () => {
  const salt = '0123456789abcdef0123456789abcdef';
  const refused = refusalMarks(salt, createHash('sha256').update(KEY).digest('hex'));
  const ctx = await setup({ initial: { version: 1, salt, refused, calls: { buckets: [] } } });
  const starting = ctx.app.start({ api_key: KEY_2 });
  const stopping = ctx.app.stop();
  await starting;
  await stopping;
  await ctx.clock.settle();
  assert.deepEqual(ctx.fs.state().refused, refused);
});

test('stop() waits for a hanging /data about 1 s, never more; the writes do not pile up', async () => {
  const ctx = await setup();
  await ask(ctx);
  ctx.fs.hold = () => new Promise(() => {});
  const before = ctx.fs.writeStarts;
  for (let i = 0; i < 1000; i += 1) ctx.app.persist();
  await ctx.clock.settle();
  assert.equal(ctx.fs.writeStarts, before + 1, 'one write runs, one waits');
  const started = ctx.clock.monotonic();
  let guard;
  const outcome = await drive(
    ctx.clock,
    Promise.race([
      ctx.app.stop().then(() => 'stopped'),
      new Promise((resolve) => {
        guard = ctx.clock.timers.setTimeout(() => resolve('hung'), 3_000);
      }),
    ]),
    { total: 4_000 },
  );
  ctx.clock.timers.clearTimeout(guard);
  assert.equal(outcome, 'stopped');
  assert.ok(ctx.clock.monotonic() - started <= 1_200);
  assert.equal(ctx.clock.pending.size, 0, 'no timer left');
});

test('a /data of {} is not a new one: only the reserve of 2 calls', async () => {
  const ctx = await setup({ initial: {}, config: { ...CONFIG, refresh_minutes: 30 } });
  await ask(ctx);
  assert.equal(fake.calls.length, 2);
  await ctx.clock.advance(30 * MIN);
  await ask(ctx);
  assert.equal(fake.calls.length, 2);
});
