// Pure logic of the fitatu-sync edge function (index.ts). Plain JavaScript with no Deno / Node APIs, so it runs
// inside the edge function and in the node tests (tests/fitatu-sync.test.js).
//
// Fitatu has no official API: these are the calls its own web app makes (reverse-engineered, e.g.
// github.com/Jezue/fitatu_library). They can change without notice.

export const FITATU_API = 'https://pl-pl.fitatu.com/api';
// Static values the Fitatu web app sends with every call (not secrets: they are in its public JS).
export const FITATU_HEADERS = {
  accept: 'application/json, text/plain, */*',
  'api-key': 'FITATU-MOBILE-APP',
  'api-secret': 'PYRXtfs88UDJMuCCrNpLV',
  'app-uuid': '64c2d1b0-c8ad-11e8-8956-0242ac120008',
  'api-cluster': 'pl-pl0',
  'app-os': 'WEB',
  'app-version': '4.13.1',
  'app-locale': 'pl_PL',
  'app-storagelocale': 'pl_PL',
  'app-searchlocale': 'pl_PL',
  'app-timezone': 'Europe/Warsaw',
  'user-agent': 'Mozilla/5.0',
};
export const TIME_ZONE = 'Europe/Warsaw';
export const DAY_KIND = 'fitatu-day';
export const STATUS_KIND = 'fitatu-status';
// Days before this keep what was logged in the app's own diary; Fitatu takes over from here.
export const START_DAY = '2026-10-20';
export const FIRST_SYNC_DAYS = 60;
export const DEFAULT_DAYS = 2;        // every 15 minutes: today and yesterday
export const MAX_DAYS = 14;
export const THROTTLE_S = 30;         // a refresh this soon after the last good one just reports it

const num = (x) => {
  if (typeof x === 'boolean' || x == null) return 0;
  const v = Number(x);
  return Number.isFinite(v) ? v : 0;
};
const r1 = (x) => Math.round(x * 10) / 10;

// The payload of a JWT (not verified, just read), or null.
export function jwtPayload(token) {
  const part = typeof token === 'string' ? token.split('.')[1] : null;
  if (!part) return null;
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (part.length % 4)) % 4);
    const p = JSON.parse(atob(b64));
    return p && typeof p === 'object' && !Array.isArray(p) ? p : null;
  } catch {
    return null;
  }
}

// The Fitatu user id carried in the login token.
export function jwtUserId(token) {
  const p = jwtPayload(token);
  const id = p && (p.id ?? p.user_id ?? p.uid ?? p.sub);
  return id == null ? null : String(id);
}

// Can a saved token still be used at `nowS` (seconds)? Tokens without an expiry are trusted for 6 hours after
// they were saved; with one, until 5 minutes before it.
export function tokenUsable(token, savedAtMs, nowMs) {
  if (!token || !jwtUserId(token)) return false;
  const exp = num(jwtPayload(token)?.exp);
  if (exp > 0) return nowMs / 1000 < exp - 300;
  return savedAtMs > 0 && nowMs - savedAtMs < 6 * 3600 * 1000;
}

// Sum every food row of a Fitatu day ({ dietPlan: { mealKey: { items: [...] } } }) into { kcal, p, c, f, items }.
// Rows carry their own portion's energy (kcal) and grams of protein, fat and carbohydrate. null when nothing was
// logged that day.
export function dayTotals(dayPlan) {
  const diet = dayPlan && typeof dayPlan === 'object' ? dayPlan.dietPlan : null;
  const t = { kcal: 0, p: 0, c: 0, f: 0 };
  let n = 0;
  for (const meal of diet && typeof diet === 'object' ? Object.values(diet) : []) {
    if (!meal || typeof meal !== 'object' || !Array.isArray(meal.items)) continue;
    for (const item of meal.items) {
      if (!item || typeof item !== 'object' || item.deletedAt) continue;
      n++;
      t.kcal += num(item.energy);
      t.p += num(item.protein);
      t.c += num(item.carbohydrate);
      t.f += num(item.fat);
    }
  }
  return n ? { kcal: Math.round(t.kcal), p: r1(t.p), c: r1(t.c), f: r1(t.f), items: n } : null;
}

// What to do with the stored record for `day`: ['put', data], ['delete', null] when the day was emptied in Fitatu,
// or [null, null] when nothing changed.
export function planDay(existing, day, totals) {
  if (!totals) return existing ? ['delete', null] : [null, null];
  const data = { day, ...totals };
  if (existing && Object.entries(data).every(([k, v]) => existing[k] === v)) return [null, null];
  return ['put', data];
}

// Local calendar day ('YYYY-MM-DD') of a Date in a time zone.
export function localDay(date, tz = TIME_ZONE) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function addDays(day, n) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// How many days to read: what was asked (1..MAX_DAYS, default DEFAULT_DAYS), or the long first window.
export function windowSize(asked, status) {
  if (!status?.first_sync_done) return FIRST_SYNC_DAYS;
  const n = Math.round(Number(asked));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_DAYS) : DEFAULT_DAYS;
}

// Days to read, oldest first: the last `n` days up to `today`, never before `start`.
export function syncDays(today, n, start = START_DAY) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = addDays(today, -i);
    if (d >= start) out.push(d);
  }
  return out;
}

// A refresh right after a good sync doesn't need to ask Fitatu again.
export function throttled(status, nowMs, seconds = THROTTLE_S) {
  if (!status || status.last_error || !status.last_sync_at) return false;
  const at = Date.parse(status.last_sync_at);
  return Number.isFinite(at) && nowMs - at >= 0 && nowMs - at < seconds * 1000;
}

// The status record after a run. Keeps the last good sync time when this one failed.
export function nextStatus(prior, { ok, error = null, nowIso, firstDone = false }) {
  const p = prior && typeof prior === 'object' ? prior : {};
  if (ok) return { ...p, last_sync_at: nowIso, last_attempt_at: nowIso, last_error: null, first_sync_done: Boolean(p.first_sync_done || firstDone) };
  return { ...p, last_attempt_at: nowIso, last_error: String(error || 'Unknown error').split('\n')[0].slice(0, 200) };
}
