// Supabase Edge Function: fitatu-sync
//
// Reads your Fitatu diary and saves each day's calories and macros as 'fitatu-day' records { day, kcal, p, c, f,
// items } in the records table, which the app syncs like everything else. A 'fitatu-status' record says when the
// last good sync was and why the last one failed, if it did.
//
// Who calls it:
//   - pg_cron every 15 minutes (today + yesterday) and once a night (the last 7 days), see supabase/fitatu-cron.sql.
//     It sends the x-cron-key header, checked against the server_secrets table (supabase/fitatu.sql).
//   - the app's Refresh button, with the logged-in user's token (Authorization: Bearer …).
// ?days=N reads the last N days (1–14). The very first run reads the last 60 days (from START_DAY on).
//
// Reliability: the Fitatu login token is kept in the fitatu_session table (service role only) and reused until it
// expires, so the function does not log in every 15 minutes. A 401 from Fitatu drops the token, logs in again and
// retries once; a network error or 5xx is retried once after a short wait.
//
// Deploy:  supabase functions deploy fitatu-sync --no-verify-jwt   (it checks the caller itself)
// Secrets (Supabase dashboard → Edge Functions → Secrets): FITATU_EMAIL, FITATU_PASSWORD.
//   Optional: FITATU_USER_ID (the app user to save for; else the project's only user).
//   SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are provided to edge functions automatically.
// Never log food data, emails, ids or tokens: only counts and short messages.

import {
  FITATU_API, FITATU_HEADERS, DAY_KIND, STATUS_KIND, jwtUserId, tokenUsable, dayTotals, planDay, localDay,
  syncDays, windowSize, throttled, nextStatus,
} from './logic.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-key',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Same fixed namespace and ids as the old scripts/fitatu_sync.py, so existing day records are updated, not doubled.
const NAMESPACE = '6f2f5a3e-6a1a-4a55-9c2e-6d0d6a1a3b10';
async function uuid5(namespace: string, name: string): Promise<string> {
  const ns = namespace.replace(/-/g, '').match(/../g)!.map((h) => parseInt(h, 16));
  const nm = new TextEncoder().encode(name);
  const data = new Uint8Array(ns.length + nm.length);
  data.set(ns);
  data.set(nm, ns.length);
  const h = new Uint8Array(await crypto.subtle.digest('SHA-1', data)).slice(0, 16);
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const hex = [...h].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function sameSecret(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

class FitatuError extends Error {
  constructor(message: string, public status = 0) { super(message); }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405);

  const url = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!url || !serviceKey) return json({ error: 'The function is not set up.' }, 503);
  const rest = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' };
  const db = (path: string, init: RequestInit = {}) => fetch(`${url}/rest/v1/${path}`, { ...init, headers: { ...rest, ...(init.headers || {}) } });

  // ---------- who is calling ----------
  let userId = '';
  const cronKey = req.headers.get('x-cron-key') || '';
  if (cronKey) {
    const r = await db('server_secrets?name=eq.fitatu_cron_key&select=value');
    const rows = r.ok ? await r.json() : [];
    if (!sameSecret(cronKey, rows?.[0]?.value || '')) return json({ error: 'Wrong cron key.' }, 401);
    userId = Deno.env.get('FITATU_USER_ID') || '';
    if (!userId) {
      const u = await fetch(`${url}/auth/v1/admin/users?per_page=1`, { headers: rest });
      userId = (u.ok ? await u.json() : null)?.users?.[0]?.id || '';
    }
  } else {
    const auth = req.headers.get('authorization') || '';
    if (auth.startsWith('Bearer ')) {
      const u = await fetch(`${url}/auth/v1/user`, { headers: { authorization: auth, apikey: serviceKey } });
      userId = (u.ok ? await u.json() : null)?.id || '';
    }
    if (!userId) return json({ error: 'Log in to refresh.' }, 401);
  }
  if (!userId) return json({ error: 'No user found in the project.' }, 500);

  // ---------- status ----------
  const statusId = await uuid5(NAMESPACE, `${userId}:fitatu-status`);
  const sr = await db(`records?id=eq.${statusId}&select=data`);
  const prior = (sr.ok ? (await sr.json())?.[0]?.data : null) || {};
  const nowMs = Date.now();
  const record = (id: string, kind: string, data: unknown, deleted = false) =>
    ({ id, user_id: userId, kind, data, deleted, updated_at: new Date().toISOString() });
  const upsert = async (rows: unknown[]) => {
    for (let i = 0; i < rows.length; i += 50) {
      const r = await db('records?on_conflict=id', {
        method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(rows.slice(i, i + 50)),
      });
      if (!r.ok) throw new Error('Could not save to the database.');
    }
  };
  const saveStatus = (data: unknown) => upsert([record(statusId, STATUS_KIND, data)]).catch(() => {});

  if (!cronKey && throttled(prior, nowMs)) return json({ ok: true, throttled: true, status: prior });

  const email = Deno.env.get('FITATU_EMAIL') || '';
  const password = Deno.env.get('FITATU_PASSWORD') || '';
  if (!email || !password) {
    const st = nextStatus(prior, { ok: false, error: 'Fitatu login is not set up (FITATU_EMAIL / FITATU_PASSWORD secrets).', nowIso: new Date().toISOString() });
    await saveStatus(st);
    return json({ ok: false, error: st.last_error, status: st }, 503);
  }

  // ---------- Fitatu session ----------
  let token = '';
  let fitatuUser = '';
  const loadSession = async () => {
    const r = await db(`fitatu_session?user_id=eq.${userId}&select=token,saved_at`);
    const row = r.ok ? (await r.json())?.[0] : null;
    if (row && tokenUsable(row.token, Date.parse(row.saved_at), Date.now())) { token = row.token; fitatuUser = jwtUserId(row.token) || ''; }
  };
  const login = async () => {
    const r = await fetch(`${FITATU_API}/login`, {
      method: 'POST', headers: { ...FITATU_HEADERS, 'content-type': 'application/json;charset=UTF-8' },
      body: JSON.stringify({ _username: email, _password: password }),
    });
    if (r.status === 401 || r.status === 422) throw new FitatuError('Fitatu rejected the email or password.', r.status);
    if (r.status === 429) throw new FitatuError('Fitatu is limiting logins right now. Trying again later.', 429);
    const b = r.ok ? await r.json().catch(() => null) : null;
    if (!b?.token || !jwtUserId(b.token)) throw new FitatuError(`Fitatu login failed (HTTP ${r.status}).`, r.status);
    token = b.token;
    fitatuUser = jwtUserId(b.token)!;
    await db('fitatu_session?on_conflict=user_id', {
      method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ user_id: userId, token, saved_at: new Date().toISOString() }),
    });
  };
  const fetchDayOnce = async (day: string) => {
    const r = await fetch(`${FITATU_API}/diet-and-activity-plan/${fitatuUser}/day/${day}`, {
      headers: { ...FITATU_HEADERS, authorization: `Bearer ${token}` },
    });
    if (r.status === 404) return {};
    if (!r.ok) throw new FitatuError(`Could not read a Fitatu day (HTTP ${r.status}).`, r.status);
    const b = await r.json().catch(() => null);
    if (!b || typeof b !== 'object') throw new FitatuError('Fitatu sent an unreadable day.', r.status);
    return b;
  };
  let relogged = false;
  const fetchDay = async (day: string): Promise<unknown> => {
    try {
      return await fetchDayOnce(day);
    } catch (e) {
      const status = e instanceof FitatuError ? e.status : 0;
      if (status === 401 && !relogged) { relogged = true; await login(); return fetchDayOnce(day); }
      if (status === 0 || status >= 500) { await sleep(1500); return fetchDayOnce(day); }
      throw e;
    }
  };

  // ---------- sync ----------
  const today = localDay(new Date());
  const asked = new URL(req.url).searchParams.get('days');
  const days = syncDays(today, windowSize(asked, prior));
  const rows: unknown[] = [];
  let read = 0;
  try {
    await loadSession();
    if (!token) await login();
    const er = await db(`records?user_id=eq.${userId}&kind=eq.${DAY_KIND}&deleted=eq.false&select=data&data->>day=gte.${days[0] || today}`);
    if (!er.ok) throw new Error('Could not read the saved days.');
    const existing = new Map<string, Record<string, unknown>>((await er.json()).map((r: { data: Record<string, unknown> }) => [r.data?.day as string, r.data]));
    for (const d of days) {
      const [action, data] = planDay(existing.get(d), d, dayTotals(await fetchDay(d)));
      read++;
      const id = await uuid5(NAMESPACE, `${userId}:fitatu:${d}`);
      if (action === 'put') rows.push(record(id, DAY_KIND, data));
      else if (action === 'delete') rows.push(record(id, DAY_KIND, { day: d }, true));
      await sleep(250);
    }
    await upsert(rows);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (rows.length) await upsert(rows).catch(() => {});
    const st = nextStatus(prior, { ok: false, error: msg, nowIso: new Date().toISOString() });
    await saveStatus(st);
    console.log(`fitatu-sync failed after ${read} day(s): ${st.last_error}`);
    return json({ ok: false, error: st.last_error, status: st }, 502);
  }

  const st = nextStatus(prior, { ok: true, nowIso: new Date().toISOString(), firstDone: true });
  await saveStatus(st);
  console.log(`fitatu-sync: read ${read} day(s), saved ${rows.length} change(s)${relogged ? ', logged in again after a 401' : ''}.`);
  return json({ ok: true, read, saved: rows.length, status: st });
});
