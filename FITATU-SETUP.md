# Setting up the Fitatu sync

You log food in **Fitatu**. Fit reads each day's calories, protein, carbs and fat from there. Nothing about food
is typed into Fit.

How it works: the Supabase function **`fitatu-sync`** logs into Fitatu as you and reads your diary.
- **Every 15 minutes** it reads today and yesterday (pg_cron, `supabase/fitatu-cron.sql`).
- **Every night** it reads the last 7 days, so edits to older days come through too.
- **Refresh** in the app (Food tab) asks it to read Fitatu right now, e.g. just after you log a meal.

It keeps the Fitatu login token (table `fitatu_session`, which only the server can read) and reuses it until it
expires, so it doesn't log in every 15 minutes. If Fitatu answers "401" it logs in again and retries once; a
network hiccup is retried once too. When a sync fails, the app shows why and when the last good one was.

The sync starts on **20 October 2026**. Days before that keep what was logged in the app's old diary.

Fitatu has no official API, so this uses the private one Fitatu's own website uses:
- It can break without warning if Fitatu changes their website. The app then says so.
- Automated access may be against Fitatu's terms of service. It only reads your own diary.

## One-time setup

### 1. Make sure you can log into Fitatu with an email and password

If you normally sign in with Google, Apple or Facebook, set a password for your Fitatu account first.

### 2. Add your Fitatu login as Supabase secrets

Supabase dashboard → your project → **Edge Functions** → **Secrets** → add:

| Name | Value |
|---|---|
| `FITATU_EMAIL` | The email you log into Fitatu with |
| `FITATU_PASSWORD` | Your Fitatu password |

### 3. Turn on the schedule

Done by Claude once the secrets are in (it runs `supabase/fitatu-cron.sql`). The tables come from
`supabase/fitatu.sql`; the function is deployed with:

```
supabase functions deploy fitatu-sync --no-verify-jwt
```

## If it fails

The Food tab shows the error:
- **"Fitatu rejected the email or password"**: check the two secrets (and step 1).
- **"Could not read a Fitatu day (HTTP …)"**: Fitatu probably changed something. Ask Claude to look at
  `supabase/functions/fitatu-sync/`.
- **"Fitatu login is not set up"**: the secrets from step 2 are missing.

Logs: Supabase dashboard → Edge Functions → fitatu-sync → Logs (only counts and short messages, never food data).
