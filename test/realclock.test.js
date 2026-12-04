// -----------------------------------------------------------------------------
// Real clock, sped up 20 times: the spacing of the calls and the /data re-read
// period are measured on real timers (late under load, never early), and
// stop() leaves nothing running.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { WeatherbitApp } from '../src/app.js';
import { CALL_GAP } from '../src/constants.js';
import { Store } from '../src/store.js';
import {
  CONFIG,
  REQUEST,
  installFetch,
  memoryFs,
  memoryLogger,
  weatherbit,
} from './helpers/fixtures.js';

const SPEED = 20;

function realClock() {
  const origin = performance.now();
  const live = new Set();
  return {
    live,
    now: () => Date.parse('2026-11-11T10:00:00Z') + (performance.now() - origin) * SPEED,
    monotonic: () => (performance.now() - origin) * SPEED,
    timers: {
      setTimeout(fn, ms) {
        const id = setTimeout(() => {
          live.delete(id);
          fn();
        }, ms / SPEED);
        live.add(id);
        return id;
      },
      clearTimeout(id) {
        live.delete(id);
        clearTimeout(id);
      },
    },
  };
}

async function until(check, label, ms = 10_000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(label());
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function makeApp(t, { fs = memoryFs(), config = CONFIG } = {}) {
  const clock = realClock();
  const gladys = createFakeGladys({ selector: 'weatherbit', config });
  const app = new WeatherbitApp({
    gladys,
    logger: memoryLogger(),
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
    store: new Store({ fs }),
  });
  t.after(() => app.stop());
  return { app, gladys, clock, fs };
}

test('the calls of one request are spaced by more than 1 s (measured)', async (t) => {
  const { app, gladys, clock } = makeApp(t, { config: { ...CONFIG, hourly: true, alerts: true } });
  const fake = installFetch(weatherbit, clock);
  t.after(() => fake.restore());
  gladys.onWeatherGet((options) => app.getWeather(options));
  await gladys.connect();
  await app.onConnected();
  const ack = await gladys.fake.weatherGet(REQUEST);
  assert.equal(ack.success, true, ack.error);
  assert.equal(fake.calls.length, 4);
  const gaps = fake.calls.slice(1).map((c, i) => c.at - fake.calls[i].at);
  // Weatherbit allows 1 call per second; the timers of the sped-up clock may
  // fire a few simulated ms early, hence the documented limit, not CALL_GAP.
  assert.ok(CALL_GAP > 1_000);
  for (const gap of gaps) assert.ok(gap >= 1_000 && gap < 8_000, `gaps ${gaps}`);
  await app.stop();
  assert.equal(clock.live.size, 0);
});

test('/data unreadable: read again every 10 s (measured), stop leaves no timer', async (t) => {
  const fs = memoryFs();
  fs.broken = true;
  const { app, gladys, clock } = makeApp(t, { fs });
  const reads = [];
  const readFile = fs.readFile;
  fs.readFile = (...args) => {
    reads.push(clock.monotonic());
    return readFile(...args);
  };
  await gladys.connect();
  await app.onConnected();
  await until(
    () => reads.length >= 4,
    () => `only ${reads.length} reads`,
  );
  const gaps = reads.slice(1).map((r, i) => r - reads[i]);
  for (const gap of gaps) {
    assert.ok(gap >= 9_000 && gap <= 25_000, `gaps ${gaps.map(Math.round)}`);
  }
  await app.stop();
  assert.equal(clock.live.size, 0);
  const count = reads.length;
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(reads.length, count);
});
