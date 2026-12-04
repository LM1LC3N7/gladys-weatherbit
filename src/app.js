// -----------------------------------------------------------------------------
// WeatherbitApp: the weather provider. Answers Gladys from per-location
// copies of each data set (current conditions, daily and hourly forecasts,
// alerts), each read at most once per its interval, one call at a time and
// never two within 1.1 s, under a budget of calls per 24 hours. Pauses after
// 429/5xx, stops after the key is refused twice in a row, and keeps all of it
// in /data across restarts.
//
// Clocks: `monotonic` decides (copy ages, pauses, budget, spacing, holds);
// `now` (wall) only dates /data and drops the past hours and days of a copy.
// -----------------------------------------------------------------------------

import { createHash, randomBytes } from 'node:crypto';
import { logger as sdkLogger } from '@gladysassistant/integration-sdk';
import { Budget, RESERVE } from './budget.js';
import {
  ANSWER_BUDGET,
  BUCKET,
  BUDGET_WINDOW,
  CALL_GAP,
  CONFIG_RETRY_MAX,
  CONFIG_RETRY_MIN,
  DATASETS,
  FALLBACK_POINT,
  FORECAST_MIN,
  HTTP_TIMEOUT,
  MAX_CACHE_ENTRIES,
  MIN_CALL_TIME,
  NOT_IN_PLAN_HOLD,
  PAUSE_429_BASE,
  PAUSE_MAX_429,
  PAUSE_MAX_ERROR,
  PAUSE_MIN,
  SAVE_WAIT,
  STALE,
  STATE_READ_TIMEOUT,
  STATE_RETRY,
  STATE_WAIT,
  STOP_WAIT,
  TEST_SPACING,
} from './constants.js';
import { normalizeConfig } from './config.js';
import { NetworkError, get } from './http.js';
import { T, en } from './i18n.js';
import {
  AnswerError,
  parseAlerts,
  parseCurrent,
  parseDaily,
  parseHourly,
  toPivot,
} from './pivot.js';
import { Store } from './store.js';
import { datasetUrl, isApiError, retryAfterMs, round3 } from './weatherbit.js';

/**
 * An error whose text exists in English and French. `global`: nothing else
 * may leave now (pause, refusal, budget, no time, stopping); otherwise only
 * this data set of this location failed.
 */
export class TextError extends Error {
  constructor(text, { global = true } = {}) {
    super(en(text));
    this.name = 'TextError';
    this.text = text;
    this.global = global;
  }
}

const HEX64 = /^[0-9a-f]{64}$/;
const MARK = /^[0-9a-f]{2}$/;
const sha = (...parts) => createHash('sha256').update(parts.join('\n')).digest('hex');

/**
 * The marks of a refused key kept in /data: two bytes of salted hashes with
 * different labels. A new key matches both by chance once in 65,536 (only
 * after a restart: while running, the full hash in memory decides).
 */
export const refusalMarks = (salt, keyId) => ({
  a: sha(salt, 'refused-a', keyId).slice(0, 2),
  b: sha(salt, 'refused-b', keyId).slice(0, 2),
});

const PARSERS = {
  current: parseCurrent,
  daily: parseDaily,
  hourly: parseHourly,
  alerts: parseAlerts,
};

export class WeatherbitApp {
  constructor({
    gladys,
    logger = sdkLogger,
    now = () => Date.now(),
    monotonic = () => performance.now(),
    timers = globalThis,
    store = new Store(),
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.now = now;
    this.monotonic = monotonic;
    this.timers = timers;
    this.store = store;
    this.closed = false;
    this.gen = 0; // configuration generation
    this.connGen = 0; // connection generation (getConfig retries)
    this.config = normalizeConfig({});
    this.state = null; // null while /data is not read
    this.rawRead = null; // the pending read of /data (one at a time)
    this.stateWaiters = [];
    this.stateTimer = null;
    this.stateBroken = false;
    this.configTimer = null;
    this.configDelay = CONFIG_RETRY_MIN;
    this.cache = new Map(); // location key -> { current, daily, hourly, alerts }
    this.inflight = new Map();
    this.notServed = new Map(); // `${key}:${dataset}` -> { until, text }
    this.holds = {}; // dataset -> monotonic end of "not in your plan"
    this.pause = null;
    this.backoff = 0;
    this.lane = Promise.resolve(); // one call at a time
    this.lastSent = -Infinity;
    this.sleepers = new Set();
    this.lastTest = -Infinity;
    this.lastStatus = null;
    this.saveFailed = false;
    this.saveSeq = 0; // number of the last write asked
    this.written = false; // a write of /data succeeded in this process
    this.writeReserve = null; // { untilMono, calls, seq } while /data cannot be written
    this.stopping = null;
    this.everAnswered = false;
    this.refusedId = null; // full hash of the key refused in THIS process
    this.lastKeyId = null;
  }

  // --- lifecycle ---------------------------------------------------------------

  /** Gladys (re)connected: read the configuration, retried without end. */
  async onConnected() {
    this.cancelConfigRetry();
    const gen = ++this.connGen;
    let config;
    try {
      config = await this.gladys.getConfig();
    } catch (err) {
      if (gen !== this.connGen || this.closed) return;
      const delay = this.configDelay;
      this.configDelay = Math.min(delay * 2, CONFIG_RETRY_MAX);
      this.logger.warn(`getConfig failed (${err?.message}): new try in ${delay / 1000} s`);
      this.lastStatus = null;
      this.setStatus(false, T.configUnread(delay));
      this.configTimer = this.timers.setTimeout(() => {
        this.configTimer = null;
        this.onConnected();
      }, delay);
      return;
    }
    if (gen !== this.connGen || this.closed) return;
    this.configDelay = CONFIG_RETRY_MIN;
    await this.start(config);
  }

  onDisconnected() {
    this.connGen += 1;
    this.cancelConfigRetry();
  }

  cancelConfigRetry() {
    if (this.configTimer) this.timers.clearTimeout(this.configTimer);
    this.configTimer = null;
  }

  /** (Re)start with a configuration. Pauses, refusals, budget and copies stay. */
  async start(config) {
    if (this.closed) return;
    const gen = ++this.gen;
    this.config = normalizeConfig(config);
    this.lastStatus = null;
    const keyId = this.config.value?.keyId ?? null;
    // Another key: the data sets refused by the plan of the old one are asked again.
    if (keyId && this.lastKeyId && keyId !== this.lastKeyId) {
      this.holds = {};
      this.notServed.clear();
    }
    if (keyId) this.lastKeyId = keyId;
    this.loadState();
    await this.waitState(STATE_WAIT);
    if (gen !== this.gen || this.closed) return;
    // A key changed while running is always tried: the refusal of the old one
    // never holds the new one back, whatever the marks of /data say.
    if (this.state?.refused && keyId && !this.isRefused(this.config)) {
      this.state.refused = null;
      this.refusedId = null;
      this.persist();
    }
    this.publishStatus();
  }

  /** Stop: nothing leaves after it; waits for /data at most STOP_WAIT (never hangs). */
  stop() {
    this.stopping ??= this.shutdown();
    return this.stopping;
  }

  async shutdown() {
    this.closed = true;
    this.gen += 1;
    this.connGen += 1;
    this.cancelConfigRetry();
    if (this.stateTimer) this.timers.clearTimeout(this.stateTimer);
    this.stateTimer = null;
    for (const resolve of this.stateWaiters.splice(0)) resolve();
    // A wait for the spacing ends now: nothing leaves after stop().
    for (const wake of [...this.sleepers]) wake();
    let timer;
    await Promise.race([
      this.store.flush(),
      new Promise((resolve) => {
        timer = this.timers.setTimeout(resolve, STOP_WAIT);
      }),
    ]);
    this.timers.clearTimeout(timer);
  }

  // --- /data -------------------------------------------------------------------

  /** Start a read of /data unless one is pending or the state is known. */
  loadState() {
    if (this.state || this.rawRead || this.closed) return;
    const read = this.store.read();
    this.rawRead = read;
    let timer;
    const timeout = new Promise((resolve) => {
      timer = this.timers.setTimeout(() => resolve('timeout'), STATE_READ_TIMEOUT);
    });
    const settle = read.then(
      (raw) => ({ raw }),
      (err) => ({ err }),
    );
    settle.then(() => {
      if (this.rawRead === read) this.rawRead = null;
    });
    Promise.race([settle, timeout]).then((outcome) => {
      this.timers.clearTimeout(timer);
      if (this.closed || this.state) return;
      if (outcome !== 'timeout' && !outcome.err) {
        this.applyState(outcome.raw);
        this.stateBroken = false;
        for (const resolve of this.stateWaiters.splice(0)) resolve();
        return;
      }
      this.logger.warn(
        `/data/state.json not read (${outcome === 'timeout' ? 'slow' : outcome.err.message}): again in 10 s`,
      );
      this.stateBroken = true;
      this.setStatus(false, T.stateUnreadable);
      // The waiters learn now that it failed (they never wait for nothing).
      for (const resolve of this.stateWaiters.splice(0)) resolve();
      if (!this.stateTimer) {
        this.stateTimer = this.timers.setTimeout(() => {
          this.stateTimer = null;
          if (this.rawRead) {
            // The previous read still hangs: never two at a time.
            settle.then(() => this.loadState());
          } else {
            this.loadState();
          }
        }, STATE_RETRY);
      }
    });
  }

  /** Resolves when the state is known or after `ms` (bounded, never hangs). */
  waitState(ms) {
    if (this.state || this.closed) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = this.timers.setTimeout(done, ms);
      const waiters = this.stateWaiters;
      function done() {
        const i = waiters.indexOf(done);
        if (i >= 0) waiters.splice(i, 1);
        resolve();
      }
      waiters.push(() => {
        this.timers.clearTimeout(timer);
        done();
      });
    });
  }

  /** `raw`: the object of /data, or null when there is no file yet. */
  applyState(raw) {
    const wall = this.now();
    const mono = this.monotonic();
    // Only a missing file is a new /data: a `{}` or a file without a readable
    // count never resets the count (reserve of 2 calls).
    const fresh = raw === null;
    raw ??= {};
    const saltOk = typeof raw.salt === 'string' && /^[0-9a-f]{32}$/.test(raw.salt);
    const marks = raw.refused;
    const state = {
      salt: saltOk ? raw.salt : randomBytes(16).toString('hex'),
      refused:
        marks && MARK.test(marks.a ?? '') && MARK.test(marks.b ?? '')
          ? { a: marks.a, b: marks.b }
          : null,
      // A file without a readable count is never taken as zero calls.
      budget: Budget.from(fresh ? undefined : (raw.calls ?? false), mono, wall),
    };
    // A pause runs on after a restart, from its wall-clock end; an end
    // further than the longest pause is invalid (clock jump, edited file).
    const p = raw.pause;
    if (p && Number.isFinite(p.untilWall) && ['429', 'error'].includes(p.kind)) {
      const left = p.untilWall - wall;
      const max = p.kind === '429' ? PAUSE_MAX_429 : PAUSE_MAX_ERROR;
      if (left > 0 && left <= max) {
        this.pause = {
          kind: p.kind,
          reason: typeof p.reason === 'string' ? p.reason.slice(0, 40) : 'error',
          untilMono: mono + left,
          untilWall: p.untilWall,
        };
        this.backoff = Number.isFinite(p.step) ? Math.min(Math.max(0, p.step), max) : 0;
      }
    }
    for (const dataset of ['daily', 'hourly', 'alerts']) {
      const left = raw.holds?.[dataset] - wall;
      if (Number.isFinite(left) && left > 0 && left <= NOT_IN_PLAN_HOLD) {
        this.holds[dataset] = mono + left;
      }
    }
    // The copies: dated by the wall clock, never from the future, never
    // older than their stale limit.
    for (const item of Array.isArray(raw.cache) ? raw.cache.slice(0, MAX_CACHE_ENTRIES) : []) {
      if (typeof item?.key !== 'string' || !HEX64.test(item.key)) continue;
      const entry = this.cache.get(item.key) ?? {};
      for (const dataset of DATASETS) {
        const slot = item[dataset];
        const age = wall - slot?.fetchedWall;
        if (!Number.isFinite(age) || age < 0 || age > STALE[dataset] || !validCopy(dataset, slot)) {
          continue;
        }
        entry[dataset] = {
          data: slot.data,
          fetchedMono: mono - age,
          fetchedWall: slot.fetchedWall,
          serverDateMs: Number.isFinite(slot.serverDateMs) ? slot.serverDateMs : undefined,
        };
      }
      if (Object.keys(entry).length > 0) this.cache.set(item.key, entry);
    }
    this.state = state;
    if (!saltOk) this.persist();
  }

  /** Write the state; resolves true when written, false otherwise (logged). */
  async persist() {
    if (!this.state) return false;
    const seq = ++this.saveSeq;
    const wall = this.now();
    const mono = this.monotonic();
    const holds = {};
    for (const [dataset, until] of Object.entries(this.holds)) {
      if (until > mono) holds[dataset] = Math.round(wall + (until - mono));
    }
    const value = {
      version: 1,
      salt: this.state.salt,
      calls: this.state.budget.toJSON(mono, wall),
      refused: this.state.refused,
      holds,
      pause: this.pause
        ? {
            kind: this.pause.kind,
            reason: this.pause.reason,
            untilWall: this.pause.untilWall,
            step: this.backoff,
          }
        : null,
      cache: [...this.cache.entries()].map(([key, entry]) => {
        const item = { key };
        for (const dataset of DATASETS) {
          const slot = entry[dataset];
          if (slot) {
            item[dataset] = {
              fetchedWall: slot.fetchedWall,
              serverDateMs: slot.serverDateMs,
              data: slot.data,
            };
          }
        }
        return item;
      }),
    };
    try {
      await this.store.save(value);
      this.saveFailed = false;
      this.written = true;
      // Written after the last call of the reserve: every call is counted on disk.
      if (this.writeReserve && seq >= this.writeReserve.seq) this.writeReserve = null;
      return true;
    } catch (err) {
      if (!this.saveFailed) this.logger.warn(`/data/state.json not written: ${err?.code ?? err}`);
      this.saveFailed = true;
      return false;
    }
  }

  /** Persist, waiting at most `ms` (a slow /data never holds a request). */
  persistWithin(ms) {
    let timer;
    return Promise.race([
      this.persist(),
      new Promise((resolve) => {
        timer = this.timers.setTimeout(() => resolve(false), ms);
      }),
    ]).finally(() => this.timers.clearTimeout(timer));
  }

  // --- status ------------------------------------------------------------------

  setStatus(connected, message) {
    const key = JSON.stringify([connected, message]);
    if (key === this.lastStatus || this.closed) return;
    this.lastStatus = key;
    Promise.resolve()
      .then(() => this.gladys.setConnectionStatus(connected, message))
      .catch((err) => this.logger.warn(`setConnectionStatus failed: ${err?.message}`));
  }

  publishStatus() {
    const cfg = this.config;
    if (!cfg.value) {
      this.setStatus(false, cfg.configured ? T.invalid(cfg.errors) : T.notConfigured);
      return;
    }
    if (!this.state) {
      if (this.stateBroken) this.setStatus(false, T.stateUnreadable);
      return;
    }
    const gate = this.gate(cfg, { test: false }) ?? this.writeBlock();
    if (gate) {
      this.setStatus(false, gate);
      return;
    }
    if (!this.everAnswered) {
      this.setStatus(true, T.ready);
      return;
    }
    const mono = this.monotonic();
    const notInPlan = ['daily', 'hourly', 'alerts'].filter(
      (d) => (d === 'daily' || cfg.value[d]) && this.holds[d] > mono,
    );
    this.setStatus(true, T.ok(notInPlan));
  }

  // --- gates ---------------------------------------------------------------------

  /** Is the configured key the refused one? Exact while running, two marks after a restart. */
  isRefused(cfg) {
    if (!this.state?.refused) return false;
    if (this.refusedId !== null) return this.refusedId === cfg.value.keyId;
    const marks = refusalMarks(this.state.salt, cfg.value.keyId);
    return marks.a === this.state.refused.a && marks.b === this.state.refused.b;
  }

  /** Why no request may leave now (a text), or null. The test ignores a refusal. */
  gate(cfg, { test }) {
    if (!test && this.isRefused(cfg)) return T.refused;
    const mono = this.monotonic();
    if (!this.state.budget.allows(mono, cfg.value.dailyBudget)) {
      return T.budget(cfg.value.dailyBudget, this.state.budget.freeIn(mono));
    }
    const left = this.pause ? this.pause.untilMono - this.monotonic() : 0;
    if (left > 0) {
      return this.pause.kind === '429' ? T.paused429(left) : T.pausedError(this.pause.reason, left);
    }
    return null;
  }

  /**
   * The count of a call could not be written (save() failed or took more than
   * SAVE_WAIT): may it leave anyway? Never before a write succeeded in this
   * process (a restart on a /data that cannot be written sends nothing, so
   * restarts never add calls); after that, a reserve of RESERVE calls per 25
   * hours, lifted once a write covering them succeeds. Returns the refusal
   * text, or null (the call is taken from the reserve).
   */
  useWriteReserve() {
    if (!this.written) return T.notWritable;
    const mono = this.monotonic();
    let reserve = this.writeReserve;
    if (!reserve || mono >= reserve.untilMono) {
      reserve = { untilMono: mono + BUDGET_WINDOW + BUCKET, calls: 0, seq: 0 };
      this.writeReserve = reserve;
      this.logger.warn(`/data/state.json not written: only ${RESERVE} calls in 25 hours`);
    }
    if (reserve.calls >= RESERVE) return T.reserveUsed(reserve.untilMono - mono);
    reserve.calls += 1;
    reserve.seq = this.saveSeq;
    return null;
  }

  /** The status while /data cannot be written (null when it can, or calls are left). */
  writeBlock() {
    if (!this.saveFailed) return null;
    if (!this.written) return T.notWritable;
    const r = this.writeReserve;
    const left = r ? r.untilMono - this.monotonic() : 0;
    return r && left > 0 && r.calls >= RESERVE ? T.reserveUsed(left) : null;
  }

  setPause(kind, ms, reason) {
    const max = kind === '429' ? PAUSE_MAX_429 : PAUSE_MAX_ERROR;
    const duration = Math.min(Math.max(ms, PAUSE_MIN), max);
    this.pause = {
      kind,
      reason,
      untilMono: this.monotonic() + duration,
      untilWall: this.now() + duration,
    };
    this.persist();
  }

  /** The next doubling step from `base`, up to `max`. */
  nextBackoff(base, max) {
    this.backoff = this.backoff ? Math.min(this.backoff * 2, max) : base;
    return this.backoff;
  }

  // --- one call at a time ------------------------------------------------------------

  /** A wait that stop() cuts short. Resolves true when it ran its course. */
  sleep(ms) {
    return new Promise((resolve) => {
      const wake = () => {
        this.timers.clearTimeout(timer);
        this.sleepers.delete(wake);
        resolve(false);
      };
      const timer = this.timers.setTimeout(() => {
        this.sleepers.delete(wake);
        resolve(true);
      }, ms);
      this.sleepers.add(wake);
    });
  }

  /**
   * Run `fn` when the previous call ended and CALL_GAP passed since it left;
   * gives up (nothing sent) when that would leave less than MIN_CALL_TIME
   * before `deadline`. A caller that gives up still keeps its place until the
   * call before it ended: two calls never overlap.
   */
  async inLane(deadline, fn) {
    const previous = this.lane;
    let release;
    this.lane = new Promise((resolve) => {
      release = resolve;
    });
    try {
      let timer;
      const ended = await Promise.race([
        previous.then(() => true),
        new Promise((resolve) => {
          timer = this.timers.setTimeout(
            () => resolve(false),
            Math.max(0, deadline - this.monotonic() - MIN_CALL_TIME),
          );
        }),
      ]);
      this.timers.clearTimeout(timer);
      if (this.closed) throw new TextError(T.stopped);
      if (!ended) throw new TextError(T.noTime);
      const gap = this.lastSent + CALL_GAP - this.monotonic();
      if (gap > 0) {
        if (deadline - this.monotonic() - gap < MIN_CALL_TIME) throw new TextError(T.noTime);
        await this.sleep(gap);
      }
      if (this.closed) throw new TextError(T.stopped);
      if (deadline - this.monotonic() < MIN_CALL_TIME) throw new TextError(T.noTime);
      return await fn();
    } finally {
      previous.then(release);
    }
  }

  /**
   * One call to Weatherbit, counted before it leaves. A 401/403 with the
   * Weatherbit error envelope on the current conditions is tried once more;
   * refused twice in a row, the key is recorded as refused (two salted marks)
   * and never sent again on its own. A 401/403 on another data set is never a
   * refusal: that data set is held 24 hours ("not in your plan").
   */
  async call(dataset, url, cfg, gen, { test = false, retried = false, deadline }) {
    const res = await this.inLane(deadline, async () => {
      const gate = this.gate(cfg, { test: test || retried });
      if (gate) throw new TextError(gate);
      this.state.budget.add(this.monotonic());
      // The count is on disk before the first byte leaves (or the reserve).
      const written = await this.persistWithin(SAVE_WAIT);
      const unsent = (text) => {
        this.state.budget.remove();
        return new TextError(text);
      };
      if (this.closed) throw unsent(T.stopped);
      // The write may have taken most of the time left: nothing leaves then.
      if (deadline - this.monotonic() < MIN_CALL_TIME) throw unsent(T.noTime);
      if (!written) {
        const refusal = this.useWriteReserve();
        if (refusal) {
          if (gen === this.gen) this.setStatus(false, refusal);
          throw unsent(refusal);
        }
      }
      // The spacing counts from the instant the request leaves.
      this.lastSent = this.monotonic();
      try {
        return await get(url, {
          timeout: Math.min(HTTP_TIMEOUT, Math.max(1, deadline - this.monotonic())),
        });
      } catch (err) {
        const reason = err instanceof NetworkError ? err.message : 'no answer';
        // An extra that fails never pauses the current conditions.
        if (dataset !== 'current') throw new TextError(T.unreadable(reason), { global: false });
        this.setPause('error', this.nextBackoff(PAUSE_MIN, PAUSE_MAX_ERROR), reason);
        if (gen === this.gen) this.publishStatus();
        throw new TextError(T.pausedError(reason, this.backoff));
      }
    });
    const keyAnswer = (res.status === 401 || res.status === 403) && isApiError(res.text);
    if (res.status === 200) {
      this.backoff = 0;
      const lifted =
        dataset === 'current' && this.state.refused !== null && this.isRefusedOrTest(cfg, test);
      const changed = this.pause !== null || lifted;
      this.pause = null;
      if (lifted) {
        this.state.refused = null;
        this.refusedId = null;
      }
      if (changed) this.persist();
      return res;
    }
    if (keyAnswer && dataset !== 'current') {
      this.holds[dataset] = this.monotonic() + NOT_IN_PLAN_HOLD;
      this.persist();
      this.logger.info(`Weatherbit: ${dataset} not in the plan of this key (HTTP ${res.status})`);
      if (gen === this.gen) this.publishStatus();
      throw new TextError(T.unreadable(`HTTP ${res.status}`), { global: false });
    }
    if (keyAnswer) {
      if (!retried) return this.call(dataset, url, cfg, gen, { test, retried: true, deadline });
      this.state.refused = refusalMarks(this.state.salt, cfg.value.keyId);
      this.refusedId = cfg.value.keyId;
      this.persist();
      this.logger.warn(`Weatherbit refused the API key (HTTP ${res.status}, twice)`);
      if (gen === this.gen) this.publishStatus();
      throw new TextError(T.refused);
    }
    if (res.status === 429) {
      const asked = retryAfterMs(res.retryAfter, res.date);
      const ms = asked ?? this.nextBackoff(PAUSE_429_BASE, PAUSE_MAX_429);
      this.setPause('429', ms, 'HTTP 429');
      if (gen === this.gen) this.publishStatus();
      throw new TextError(T.paused429(this.pause.untilMono - this.monotonic()));
    }
    const reason = `HTTP ${res.status}`;
    if (
      res.status === 204 ||
      (res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 403)
    ) {
      // No data here (204, 400, 404...): no global pause, the caller holds
      // this data set of this location back for one interval.
      throw new TextError(T.notServed(reason), { global: false });
    }
    if (dataset !== 'current') throw new TextError(T.unreadable(reason), { global: false });
    this.setPause('error', this.nextBackoff(PAUSE_MIN, PAUSE_MAX_ERROR), reason);
    if (gen === this.gen) this.publishStatus();
    throw new TextError(T.pausedError(reason, this.backoff));
  }

  /** A success lifts the refusal of this very key (or any refusal, from the test). */
  isRefusedOrTest(cfg, test) {
    return test || this.isRefused(cfg);
  }

  // --- the weather -------------------------------------------------------------

  async ensureReady() {
    const cfg = this.config;
    if (!cfg.value) throw new TextError(cfg.configured ? T.invalid(cfg.errors) : T.notConfigured);
    if (!this.state) {
      this.loadState();
      await this.waitState(STATE_WAIT);
      if (!this.state) throw new TextError(T.stateUnreadable);
    }
    return cfg;
  }

  /** The data sets asked for with this configuration. */
  wanted(cfg) {
    return DATASETS.filter((d) => d === 'current' || d === 'daily' || cfg.value[d]);
  }

  /** How often a data set is read. */
  interval(dataset, cfg) {
    return dataset === 'daily' || dataset === 'hourly'
      ? Math.max(cfg.value.refreshMs, FORECAST_MIN)
      : cfg.value.refreshMs;
  }

  locationKey(point) {
    return sha(this.state.salt, point.latitude, point.longitude);
  }

  /** The data sets of a location due now (not held, older than their interval). */
  due(key, cfg) {
    const mono = this.monotonic();
    const entry = this.cache.get(key) ?? {};
    return this.wanted(cfg).filter((d) => {
      if (this.holds[d] > mono) return false;
      const held = this.notServed.get(`${key}:${d}`);
      if (held && mono < held.until) return false;
      const slot = entry[d];
      return !slot || mono - slot.fetchedMono >= this.interval(d, cfg);
    });
  }

  /** onWeatherGet: answered from the copies, after the calls that are due (under 15 s). */
  async getWeather({ latitude, longitude, units } = {}) {
    const started = this.monotonic();
    const cfg = await this.ensureReady();
    if (
      typeof latitude !== 'number' ||
      typeof longitude !== 'number' ||
      !(Math.abs(latitude) <= 90) ||
      !(Math.abs(longitude) <= 180)
    ) {
      throw new TextError(T.badLocation);
    }
    const deadline = started + ANSWER_BUDGET;
    const point = { latitude: round3(latitude), longitude: round3(longitude) };
    const key = this.locationKey(point);
    let failure;
    if (this.due(key, cfg).length > 0) {
      let pending = this.inflight.get(key);
      if (!pending) {
        pending = this.refresh(key, point, cfg, deadline);
        this.inflight.set(key, pending);
        pending.finally(() => this.inflight.delete(key)).catch(() => {});
      }
      failure = await pending;
    }
    return this.answer(key, cfg, units, failure);
  }

  /**
   * Read the due data sets of a location, the current conditions first.
   * Resolves the error of the current conditions (or of a global stop), or
   * undefined; a failed extra only keeps its older copy.
   */
  async refresh(key, point, cfg, deadline) {
    const gen = this.gen;
    let failure;
    for (const dataset of this.due(key, cfg)) {
      // Without current conditions Gladys gets no weather: the extras would
      // only spend the quota.
      if (dataset !== 'current' && !this.fresh(this.cache.get(key), 'current')) break;
      try {
        await this.fetchDataset(key, dataset, point, cfg, gen, deadline);
      } catch (err) {
        if (!(err instanceof TextError)) throw err;
        if (dataset === 'current' || err.global) failure ??= err;
        if (err.global) break;
      }
    }
    return failure;
  }

  async fetchDataset(key, dataset, point, cfg, gen, deadline, { test = false } = {}) {
    const url = datasetUrl(dataset, { ...point, apiKey: cfg.value.apiKey });
    const holdKey = `${key}:${dataset}`;
    let res;
    try {
      res = await this.call(dataset, url, cfg, gen, { test, deadline });
    } catch (err) {
      if (err instanceof TextError && !err.global) {
        this.notServed.delete(holdKey);
        this.notServed.set(holdKey, {
          until: this.monotonic() + this.interval(dataset, cfg),
          text: err.text,
        });
        // Bounded: the oldest hold goes first.
        while (this.notServed.size > MAX_CACHE_ENTRIES * DATASETS.length) {
          this.notServed.delete(this.notServed.keys().next().value);
        }
      }
      throw err;
    }
    this.notServed.delete(holdKey);
    let data;
    try {
      data = PARSERS[dataset](res.text);
    } catch (err) {
      if (!(err instanceof AnswerError)) throw err;
      if (dataset !== 'current') {
        // An unreadable extra: held for one interval at this location only.
        this.notServed.set(holdKey, {
          until: this.monotonic() + this.interval(dataset, cfg),
          text: T.unreadable(err.message),
        });
        throw new TextError(T.unreadable(err.message), { global: false });
      }
      this.setPause('error', this.nextBackoff(PAUSE_MIN, PAUSE_MAX_ERROR), err.message);
      if (gen === this.gen) this.publishStatus();
      throw new TextError(T.pausedError(err.message, this.backoff));
    }
    const serverDateMs = Date.parse(res.date ?? '');
    const entry = this.cache.get(key) ?? {};
    entry[dataset] = {
      data,
      fetchedMono: this.monotonic(),
      fetchedWall: this.now(),
      serverDateMs: Number.isFinite(serverDateMs) ? serverDateMs : undefined,
    };
    this.cache.delete(key);
    this.cache.set(key, entry);
    while (this.cache.size > MAX_CACHE_ENTRIES) {
      this.cache.delete(this.cache.keys().next().value);
    }
    this.persist();
    if (dataset === 'current') this.everAnswered = true;
    if (gen === this.gen) this.publishStatus();
    return entry[dataset];
  }

  /** A copy of a data set still young enough to be served, or null. */
  fresh(entry, dataset) {
    const slot = entry?.[dataset];
    return slot && this.monotonic() - slot.fetchedMono <= STALE[dataset] ? slot : null;
  }

  answer(key, cfg, units, failure) {
    const entry = this.cache.get(key);
    const current = this.fresh(entry, 'current');
    if (!current) {
      // No current conditions under 2 hours old: an error, and Gladys falls
      // back to its next provider.
      const held = this.notServed.get(`${key}:current`);
      throw failure ?? new TextError(held?.text ?? T.unreadable('no data'));
    }
    const wanted = this.wanted(cfg);
    const pick = (d) => (wanted.includes(d) ? this.fresh(entry, d) : null);
    const alerts = pick('alerts');
    const elapsed = alerts ? this.monotonic() - alerts.fetchedMono : 0;
    return toPivot(
      {
        current: current.data,
        daily: pick('daily')?.data ?? null,
        hourly: pick('hourly')?.data ?? null,
        alerts: alerts?.data ?? null,
      },
      {
        units: units === 'us' ? 'us' : 'metric',
        nowMs: this.now(),
        serverNowMs: alerts?.serverDateMs === undefined ? undefined : alerts.serverDateMs + elapsed,
      },
    );
  }

  // --- the test button -----------------------------------------------------------

  /** One call to /current at the first located house; a success lifts a refusal. */
  async testConnection() {
    let cfg;
    try {
      cfg = await this.ensureReady();
    } catch (err) {
      return err.text ?? { en: err.message, fr: err.message };
    }
    const since = this.monotonic() - this.lastTest;
    if (since < TEST_SPACING) return T.testWait(TEST_SPACING - since);
    const gate = this.gate(cfg, { test: true });
    if (gate) return gate;
    this.lastTest = this.monotonic();
    const deadline = this.monotonic() + ANSWER_BUDGET;
    const gen = this.gen;
    const houses = await Promise.resolve()
      .then(() => this.gladys.getHouses())
      .catch(() => []);
    const house = (Array.isArray(houses) ? houses : []).find(
      (h) =>
        typeof h?.latitude === 'number' &&
        typeof h?.longitude === 'number' &&
        Math.abs(h.latitude) <= 90 &&
        Math.abs(h.longitude) <= 180,
    );
    const source = house ?? FALLBACK_POINT;
    const point = { latitude: round3(source.latitude), longitude: round3(source.longitude) };
    try {
      const slot = await this.fetchDataset(
        this.locationKey(point),
        'current',
        point,
        cfg,
        gen,
        deadline,
        { test: true },
      );
      if (gen === this.gen) {
        this.lastStatus = null;
        this.publishStatus();
      }
      return T.testOk({
        temperature: Math.round(slot.data.temperature * 10) / 10,
        calls: this.state.budget.count(this.monotonic()),
        budget: cfg.value.dailyBudget,
      });
    } catch (err) {
      return err.text ?? { en: err.message, fr: err.message };
    }
  }
}

/** A copy read back from /data has the shape its data set needs. */
function validCopy(dataset, slot) {
  const data = slot?.data;
  if (dataset === 'current') {
    return typeof data?.asOf === 'string' && typeof data?.temperature === 'number';
  }
  if (!Array.isArray(data)) return false;
  if (dataset === 'daily') return data.every((d) => typeof d?.noon === 'string');
  if (dataset === 'hourly') return data.every((h) => typeof h?.start === 'string');
  return data.every((a) => typeof a?.title === 'string');
}
