-- Schedules the Fitatu sync (run after supabase/fitatu.sql and once the FITATU_EMAIL / FITATU_PASSWORD
-- secrets are set): supabase db query --linked -f supabase/fitatu-cron.sql
--   every 15 minutes: today and yesterday
--   every night at 03:05 UTC: the last 7 days, to catch edits to older days
-- pg_net makes the HTTP call; the key comes from server_secrets, so it never appears here.

create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.call_fitatu_sync(days int) returns bigint
language sql security definer set search_path = public, extensions as $$
  select net.http_post(
    url := 'https://txhcnqwrdazgaxjwabln.supabase.co/functions/v1/fitatu-sync?days=' || days,
    headers := jsonb_build_object('content-type', 'application/json',
      'x-cron-key', (select value from server_secrets where name = 'fitatu_cron_key')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
$$;
revoke all on function public.call_fitatu_sync(int) from public, anon, authenticated;

select cron.schedule('fitatu-sync-15min', '*/15 * * * *', $$ select public.call_fitatu_sync(2) $$);
select cron.schedule('fitatu-sync-nightly', '5 3 * * *', $$ select public.call_fitatu_sync(7) $$);
