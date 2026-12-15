-- Starts the Garmin sleep sync (.github/workflows/garmin-sync.yml) from Supabase instead of relying on
-- GitHub's own schedule, which skips most runs (often only one a day, sometimes before you wake up).
-- pg_cron here runs on time; it asks GitHub to start the workflow through the workflow_dispatch API.
--
-- Run once, after supabase/fitatu.sql (it creates server_secrets):
--   1. Put a GitHub fine-grained token (repo matjan00/fitness-app only, permission "Actions: Read and write")
--      into the database yourself, in the Supabase SQL editor:
--        insert into server_secrets (name, value) values ('github_dispatch_token', '<token>')
--        on conflict (name) do update set value = excluded.value;
--   2. supabase db query --linked -f supabase/garmin-cron.sql
--
-- Times are UTC (Poland is UTC+1 in winter, UTC+2 in summer):
--   every hour 04:40–08:40 → the night you just woke up from arrives within an hour of getting up
--   12:40 and 18:40        → catches a late lie-in or a watch that synced late

create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.call_garmin_sync() returns bigint
language sql security definer set search_path = public, extensions as $$
  select net.http_post(
    url := 'https://api.github.com/repos/matjan00/fitness-app/actions/workflows/garmin-sync.yml/dispatches',
    headers := jsonb_build_object(
      'accept', 'application/vnd.github+json',
      'content-type', 'application/json',
      'user-agent', 'fitness-app-cron',
      'x-github-api-version', '2022-11-28',
      'authorization', 'Bearer ' || (select value from server_secrets where name = 'github_dispatch_token')),
    body := '{"ref":"main"}'::jsonb,
    timeout_milliseconds := 20000
  );
$$;
revoke all on function public.call_garmin_sync() from public, anon, authenticated;

select cron.schedule('garmin-sync-morning', '40 4-8 * * *', $$ select public.call_garmin_sync() $$);
select cron.schedule('garmin-sync-day', '40 12,18 * * *', $$ select public.call_garmin_sync() $$);
