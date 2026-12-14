#!/usr/bin/env python3
"""Pull nightly sleep from Garmin Connect (unofficial API via the garminconnect library) and write
it into the cut plan's 'daily' records in the Supabase `records` table as sleepHours (with
sleepSource 'garmin'); a value typed in by hand in the app is never overwritten. Running activities
are no longer synced (the app has no running part since v75).

Runs on a schedule from .github/workflows/garmin-sync.yml. This repo (and its Actions logs) are
PUBLIC — never print sleep data, names, emails, user ids or tokens. Only counts and generic messages.

Pure / testable logic (no network) lives in functions that take plain dicts and return plain
dicts, so scripts/test_garmin_sync.py can exercise them without garminconnect installed.
Everything that talks to the network (Garmin login, Garmin API calls, Supabase REST) is kept in
separate functions and imports its dependencies lazily.
"""
import json
import math
import os
import sys
import time
import uuid
import urllib.request
import urllib.error
from datetime import datetime, timedelta, timezone

# ---------------------------------------------------------------------------
# Config / constants
# ---------------------------------------------------------------------------

STATUS_KIND = "garmin-status"
DAILY_KIND = "daily"
FIRST_SLEEP_DAYS = 30
INCREMENTAL_SLEEP_DAYS = 7
REQUEST_SLEEP_S = 1.0
NAMESPACE = uuid.UUID("6f2f5a3e-6a1a-4a55-9c2e-6d0d6a1a3b10")  # fixed namespace for this app's uuid5 ids


# ---------------------------------------------------------------------------
# Pure helpers (no network)
# ---------------------------------------------------------------------------

def status_record_id(user_id):
    return str(uuid.uuid5(NAMESPACE, f"{user_id}:garmin-status"))


def _num(x):
    try:
        if x is None:
            return None
        v = float(x)
        return v if math.isfinite(v) else None
    except (TypeError, ValueError):
        return None


def daily_record_id(user_id, day):
    return str(uuid.uuid5(NAMESPACE, f"{user_id}:daily:{day}"))


def sleep_hours(sleep_data):
    """Hours actually asleep (light + deep + REM, awake time excluded) from a get_sleep_data
    response, rounded to 0.1 h. None when the watch recorded no sleep that night."""
    dto = (sleep_data or {}).get("dailySleepDTO") or {}
    secs = _num(dto.get("sleepTimeSeconds"))
    if not secs or secs <= 0:
        return None
    return round(secs / 3600, 1)


def sleep_days(status, today):
    """Calendar days (YYYY-MM-DD, oldest first) to fetch sleep for. Garmin files a night under
    the day you woke up, which is the day the app's "Sleep last night" belongs to."""
    n = INCREMENTAL_SLEEP_DAYS if (status or {}).get("sleep_sync_done") else FIRST_SLEEP_DAYS
    return [(today - timedelta(days=i)).isoformat() for i in range(n - 1, -1, -1)]


def merge_sleep(existing, day, hours, replace_typed=False):
    """New data for the daily record of `day`, or None if nothing should change. Sleep typed in
    by hand (sleepHours set without sleepSource 'garmin') wins unless replace_typed is set."""
    cur = dict(existing or {})
    typed_by_hand = cur.get("sleepHours") is not None and cur.get("sleepSource") != "garmin"
    if hours is None or (typed_by_hand and not replace_typed):
        return None
    if cur.get("sleepHours") == hours and cur.get("sleepSource") == "garmin":
        return None
    cur.update({"day": day, "sleepHours": hours, "sleepSource": "garmin"})
    return cur


# ---------------------------------------------------------------------------
# Supabase REST (network)
# ---------------------------------------------------------------------------

def _http(method, url, headers, body=None, timeout=20):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
            return resp.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, raw.decode(errors="replace")


def supabase_headers(secret_key):
    return {
        "apikey": secret_key,
        "Authorization": f"Bearer {secret_key}",
        "Content-Type": "application/json",
    }


def get_sole_user_id(supabase_url, secret_key, override=None):
    if override:
        return override
    status, body = _http(
        "GET",
        f"{supabase_url}/auth/v1/admin/users",
        supabase_headers(secret_key),
    )
    if status >= 300 or not body:
        raise RuntimeError("Could not look up the app's user via Supabase Auth admin API.")
    users = body.get("users", body) if isinstance(body, dict) else body
    if not users:
        raise RuntimeError("No user found in the Supabase project.")
    return users[0]["id"]


def fetch_dailies(supabase_url, secret_key, user_id, since_day):
    """Existing daily rows from since_day on, keyed by day -> (id, data). If a day somehow has
    several rows, keep the most recently updated one."""
    status, body = _http(
        "GET",
        f"{supabase_url}/rest/v1/records?user_id=eq.{user_id}&kind=eq.{DAILY_KIND}&deleted=eq.false&select=id,data,updated_at&order=updated_at.asc",
        supabase_headers(secret_key),
    )
    if status >= 300:
        raise RuntimeError("Could not read the daily log from Supabase.")
    out = {}
    for row in body or []:
        day = (row.get("data") or {}).get("day")
        if day and day >= since_day:
            out[day] = (row["id"], row["data"])
    return out


def upsert_records(supabase_url, secret_key, rows):
    if not rows:
        return
    headers = supabase_headers(secret_key)
    headers["Prefer"] = "resolution=merge-duplicates"
    for i in range(0, len(rows), 50):
        batch = rows[i:i + 50]
        status, body = _http(
            "POST",
            f"{supabase_url}/rest/v1/records?on_conflict=id",
            headers,
            body=batch,
        )
        if status >= 300:
            raise RuntimeError("Could not save to Supabase.")


def upsert_status(supabase_url, secret_key, user_id, data):
    row = {
        "id": status_record_id(user_id),
        "user_id": user_id,
        "kind": STATUS_KIND,
        "data": data,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "deleted": False,
    }
    upsert_records(supabase_url, secret_key, [row])


# ---------------------------------------------------------------------------
# Garmin login + fetch (network, garminconnect imported lazily)
# ---------------------------------------------------------------------------

def garmin_login():
    """Log in to Garmin Connect. Prefers a saved garth token string (GARMIN_TOKENS secret) over
    email/password, since email/password logins are more likely to hit MFA / rate limits."""
    tokens = os.environ.get("GARMIN_TOKENS")
    email = os.environ.get("GARMIN_EMAIL")
    password = os.environ.get("GARMIN_PASSWORD")

    try:
        import garminconnect  # noqa: F401  (lazy import so unit tests don't need it installed)
        from garminconnect import Garmin
    except ImportError as e:
        raise RuntimeError("The garminconnect package is not installed.") from e

    if tokens:
        try:
            try:
                import garth
            except ImportError:
                # Newer garminconnect (0.3+) no longer uses garth: hand it the token JSON directly.
                client = Garmin(email or "token-login")
                client.login(tokenstore=tokens)
                return client
            garth.client.loads(tokens)
            client = Garmin(email or "token-login")
            client.garth = garth.client
            client.display_name = client.garth.profile.get("displayName") if client.garth.profile else None
            return client
        except Exception as e:
            raise RuntimeError(f"Saved Garmin login (GARMIN_TOKENS) did not work: {type(e).__name__}. It may have expired — generate a new one with scripts/garmin_login_once.py.") from e

    if not email or not password:
        raise RuntimeError("No Garmin login available: set GARMIN_EMAIL + GARMIN_PASSWORD, or GARMIN_TOKENS.")

    try:
        client = Garmin(email, password)
        client.login()
        return client
    except Exception as e:
        msg = str(e).lower()
        if "429" in msg or "rate" in msg:
            raise RuntimeError("Garmin is rate-limiting logins (429). Try again later.") from e
        if "mfa" in msg or "code" in msg and "verif" in msg:
            raise RuntimeError(
                "Garmin is asking for a two-step verification code, which this automated job can't "
                "enter. Turn off two-step verification for the Garmin account used here, or generate "
                "a GARMIN_TOKENS secret once with scripts/garmin_login_once.py (see GARMIN-SETUP.md)."
            ) from e
        raise RuntimeError("Could not log in to Garmin Connect — check GARMIN_EMAIL / GARMIN_PASSWORD.") from e


def fetch_sleep(client, day):
    try:
        return client.get_sleep_data(day) or {}
    except Exception:
        return {}


def sync_sleep(client, supabase_url, secret_key, user_id, status):
    """Fetch recent nights and write sleepHours into the daily log. Returns nights saved."""
    days = sleep_days(status, datetime.now(timezone.utc).date())
    existing = fetch_dailies(supabase_url, secret_key, user_id, days[0])
    replace_typed = os.environ.get("REPLACE_TYPED_SLEEP") == "true"
    rows = []
    for day in days:
        hours = sleep_hours(fetch_sleep(client, day))
        rec_id, data = existing.get(day, (daily_record_id(user_id, day), None))
        new = merge_sleep(data, day, hours, replace_typed)
        if new is not None:
            rows.append({
                "id": rec_id,
                "user_id": user_id,
                "kind": DAILY_KIND,
                "data": new,
                "updated_at": datetime.now(timezone.utc).isoformat(),
                "deleted": False,
            })
        time.sleep(REQUEST_SLEEP_S)
    upsert_records(supabase_url, secret_key, rows)
    return len(rows)


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def log(msg):
    print(msg, flush=True)


def main():
    supabase_url = os.environ.get("SUPABASE_URL", "https://txhcnqwrdazgaxjwabln.supabase.co").rstrip("/")
    secret_key = os.environ.get("SUPABASE_SECRET_KEY")
    if not secret_key:
        log("Missing SUPABASE_SECRET_KEY secret.")
        return 1
    user_override = os.environ.get("SUPABASE_USER_ID")

    try:
        user_id = get_sole_user_id(supabase_url, secret_key, user_override)
    except Exception as e:
        log(f"Could not determine the app user: {e}")
        return 1

    status_id = status_record_id(user_id)
    status, sbody = _http("GET", f"{supabase_url}/rest/v1/records?id=eq.{status_id}&select=data", supabase_headers(secret_key))
    prior_status = (sbody[0]["data"] if status == 200 and sbody else {}) or {}

    try:
        client = garmin_login()
    except Exception as e:
        short = str(e).splitlines()[0]
        log(f"Garmin login failed: {short}")
        try:
            upsert_status(supabase_url, secret_key, user_id, {**prior_status, "last_error": short})
        except Exception:
            pass
        return 1

    try:
        nights = sync_sleep(client, supabase_url, secret_key, user_id, prior_status)
    except Exception as e:
        short = f"Could not sync sleep: {type(e).__name__}"
        log(short)
        try:
            upsert_status(supabase_url, secret_key, user_id, {**prior_status, "last_error": short})
        except Exception:
            pass
        return 1

    new_status = {
        "last_sync_at": datetime.now(timezone.utc).isoformat(),
        "sleep_sync_done": True,
        "last_error": None,
    }
    try:
        upsert_status(supabase_url, secret_key, user_id, new_status)
    except Exception as e:
        log(f"Saved sleep but could not update sync status: {e}")
        return 1

    log(f"Garmin sync complete: saved {nights} night(s).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
