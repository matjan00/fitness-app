import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  jwtUserId, tokenUsable, dayTotals, planDay, localDay, syncDays, windowSize, throttled, nextStatus,
  FIRST_SYNC_DAYS, DEFAULT_DAYS, MAX_DAYS,
} from '../supabase/functions/fitatu-sync/logic.js';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (payload) => `x.${b64(payload)}.sig`;
const row = (energy, protein, carbohydrate, fat, extra = {}) => ({ energy, protein, carbohydrate, fat, ...extra });

test('day totals add up every meal, skip deleted rows and junk', () => {
  const plan = { dietPlan: {
    breakfast: { items: [row(400, 30, 40, 10), row('100', '5.25', null, 'x')] },
    lunch: { items: [row(600, 50, 60, 20), row(999, 99, 99, 99, { deletedAt: '2026-12-01' }), null] },
    snack: null,
  } };
  assert.deepEqual(dayTotals(plan), { kcal: 1100, p: 85.3, c: 100, f: 30, items: 3 });
  assert.equal(dayTotals({ dietPlan: { breakfast: { items: [] } } }), null);
  assert.equal(dayTotals({}), null);
  assert.equal(dayTotals(null), null);
});

test('planDay saves new and changed days, skips unchanged, deletes emptied', () => {
  const t = { kcal: 1800, p: 130, c: 200, f: 60, items: 9 };
  assert.deepEqual(planDay(null, '2026-12-14', t), ['put', { day: '2026-12-14', ...t }]);
  assert.deepEqual(planDay({ day: '2026-12-14', ...t }, '2026-12-14', t), [null, null]);
  assert.equal(planDay({ day: '2026-12-14', ...t }, '2026-12-14', { ...t, kcal: 1900 })[0], 'put');
  assert.deepEqual(planDay({ day: '2026-12-14', ...t }, '2026-12-14', null), ['delete', null]);
  assert.deepEqual(planDay(null, '2026-12-14', null), [null, null]);
});

test('sync window: long first run, then what was asked, never before the start day', () => {
  assert.equal(windowSize(2, {}), FIRST_SYNC_DAYS);
  assert.equal(windowSize(undefined, { first_sync_done: true }), DEFAULT_DAYS);
  assert.equal(windowSize('7', { first_sync_done: true }), 7);
  assert.equal(windowSize(99, { first_sync_done: true }), MAX_DAYS);
  assert.equal(windowSize(0, { first_sync_done: true }), DEFAULT_DAYS);
  assert.deepEqual(syncDays('2026-12-14', 2), ['2026-12-13', '2026-12-14']);
  assert.deepEqual(syncDays('2026-10-21', 5), ['2026-10-20', '2026-10-21']);
});

test('local day is the Warsaw day', () => {
  assert.equal(localDay(new Date('2026-12-14T22:30:00Z')), '2026-12-14'); // 23:30 CET
  assert.equal(localDay(new Date('2026-12-14T23:30:00Z')), '2026-12-15'); // 00:30 CET
});

test('saved Fitatu token: used until 5 minutes before it expires', () => {
  const now = Date.parse('2026-12-14T12:00:00Z');
  const exp = now / 1000 + 3600;
  assert.equal(jwtUserId(jwt({ id: 42 })), '42');
  assert.equal(jwtUserId('nonsense'), null);
  assert.equal(tokenUsable(jwt({ id: 42, exp }), 0, now), true);
  assert.equal(tokenUsable(jwt({ id: 42, exp: now / 1000 + 120 }), 0, now), false);
  assert.equal(tokenUsable(jwt({ id: 42 }), now - 3600 * 1000, now), true);     // no expiry: 6 hours
  assert.equal(tokenUsable(jwt({ id: 42 }), now - 7 * 3600 * 1000, now), false);
  assert.equal(tokenUsable(jwt({ exp }), 0, now), false);                         // no user id
  assert.equal(tokenUsable(null, 0, now), false);
});

test('refresh right after a good sync is throttled, never after an error', () => {
  const now = Date.parse('2026-12-14T12:00:00Z');
  assert.equal(throttled({ last_sync_at: '2026-12-14T11:59:50Z' }, now), true);
  assert.equal(throttled({ last_sync_at: '2026-12-14T11:58:00Z' }, now), false);
  assert.equal(throttled({ last_sync_at: '2026-12-14T11:59:50Z', last_error: 'x' }, now), false);
  assert.equal(throttled(null, now), false);
});

test('status keeps the last good sync when a run fails', () => {
  const good = nextStatus({}, { ok: true, nowIso: 'T1', firstDone: true });
  assert.deepEqual(good, { last_sync_at: 'T1', last_attempt_at: 'T1', last_error: null, first_sync_done: true });
  const bad = nextStatus(good, { ok: false, error: 'Fitatu said no\nmore', nowIso: 'T2' });
  assert.deepEqual(bad, { last_sync_at: 'T1', last_attempt_at: 'T2', last_error: 'Fitatu said no', first_sync_done: true });
});
