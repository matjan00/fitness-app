// Fitatu sync, app side. The server (edge function fitatu-sync, pg_cron every 15 minutes) saves each day's
// totals as 'fitatu-day' records and its state as one 'fitatu-status' record. Here: how fresh that is, and the
// Refresh button, which asks the server to read Fitatu now and then pulls the result down.

import * as store from './store.js';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

export const STALE_MIN = 60; // older than this (or failing) shows as a warning
export const status = () => store.all('fitatu-status')[0] || null;

export function ago(iso) {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (!(min > 1)) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}

// { state: 'none' | 'ok' | 'stale' | 'error', text } for a short line under the food numbers.
export function freshness(st = status(), now = Date.now()) {
  if (!st) return { state: 'none', text: 'Not connected to Fitatu yet' };
  const last = st.last_sync_at ? Date.parse(st.last_sync_at) : NaN;
  const since = Number.isFinite(last) ? ` · last good sync ${ago(st.last_sync_at)}` : '';
  if (st.last_error) return { state: 'error', text: `Fitatu sync problem: ${st.last_error}${since}` };
  if (!Number.isFinite(last)) return { state: 'none', text: 'Not synced from Fitatu yet' };
  if (now - last > STALE_MIN * 60000) return { state: 'stale', text: `Fitatu last synced ${ago(st.last_sync_at)}` };
  return { state: 'ok', text: `Fitatu · ${ago(st.last_sync_at)}` };
}

let running = null;
export const refreshing = () => Boolean(running);

// Ask the server to read Fitatu now (today and yesterday), then download what it saved.
// Resolves to { ok, error? }. Never throws.
export function refresh() {
  running ??= (async () => {
    try {
      if (!store.client) return { ok: false, error: 'Log in to sync with Fitatu.' };
      const s = await store.session();
      if (!s?.access_token) return { ok: false, error: 'Log in to sync with Fitatu.' };
      const r = await fetch(`${SUPABASE_URL}/functions/v1/fitatu-sync?days=2`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${s.access_token}`, apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
        body: '{}',
      });
      const b = await r.json().catch(() => ({}));
      await store.syncNow().catch(() => {});
      return r.ok && b.ok ? { ok: true } : { ok: false, error: b.error || `Fitatu sync failed (HTTP ${r.status}).` };
    } catch {
      return { ok: false, error: 'No connection. Try again when you are online.' };
    } finally {
      running = null;
    }
  })();
  return running;
}
