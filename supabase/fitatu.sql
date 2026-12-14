-- Fitatu sync (edge function fitatu-sync). Run once: supabase db query --linked -f supabase/fitatu.sql
-- Both tables are for the edge function only: RLS is on with no policies, so logged-in users (the app) get
-- nothing and only the service role reads and writes them.

-- The Fitatu login token, reused until it expires so the function doesn't log in every 15 minutes.
create table if not exists fitatu_session (
  user_id uuid primary key references auth.users(id) on delete cascade,
  token text not null,
  saved_at timestamptz not null default now()
);
alter table fitatu_session enable row level security;
grant all on fitatu_session to service_role;

-- Keys the server uses to call itself (pg_cron → edge function). Generated here, inside the database,
-- so they never have to be copied anywhere.
create table if not exists server_secrets (
  name text primary key,
  value text not null
);
alter table server_secrets enable row level security;
grant all on server_secrets to service_role;

insert into server_secrets (name, value)
values ('fitatu_cron_key', encode(extensions.gen_random_bytes(24), 'hex'))
on conflict (name) do nothing;
