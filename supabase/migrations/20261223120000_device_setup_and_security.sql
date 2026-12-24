-- Device setup assistant, room permissions and security cases.
-- Additive only: no data is changed or removed. Safe to run more than once.

-- 1. How each device is built: board, wiring (pin numbers), sensors and actuators. No secrets: Wi-Fi and keys never come here.
create table if not exists public.device_configs (
  device_id uuid primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  board text not null check (board ~ '^[a-z0-9-]{2,40}$'),
  parts jsonb not null default '[]'::jsonb check (jsonb_typeof(parts) = 'array' and jsonb_array_length(parts) <= 16),
  telemetry_ms integer not null default 10000 check (telemetry_ms between 2000 and 3600000),
  build_sha text,
  uploaded_at timestamptz,
  verified_at timestamptz,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (device_id, org_id) references public.devices(id, org_id) on delete cascade
);
create index if not exists device_configs_org_idx on public.device_configs (org_id);

-- 2. Who may enter which room. 'open': every registered badge. 'restricted': only people with a grant.
alter table public.rooms add column if not exists access_mode text not null default 'open';
alter table public.rooms drop constraint if exists rooms_access_mode_check;
alter table public.rooms add constraint rooms_access_mode_check check (access_mode in ('open', 'restricted'));

create table if not exists public.room_access_grants (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  room_id uuid not null,
  person_id text not null check (char_length(person_id) between 1 and 64),
  person_name text not null check (char_length(person_name) <= 80),
  valid_until timestamptz,
  granted_by uuid references auth.users(id) on delete set null,
  granted_at timestamptz not null default now(),
  revoked_by uuid references auth.users(id) on delete set null,
  revoked_at timestamptz,
  foreign key (room_id, org_id) references public.rooms(id, org_id) on delete cascade
);
create unique index if not exists room_access_grants_active_uidx on public.room_access_grants (room_id, person_id) where revoked_at is null;
create index if not exists room_access_grants_org_idx on public.room_access_grants (org_id, room_id);

-- 3. Security cases: something worth a look, with the evidence as it was. A case never says who did it.
create table if not exists public.security_cases (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  room_id uuid references public.rooms(id) on delete set null,
  device_id uuid references public.devices(id) on delete set null,
  kind text not null check (kind in ('failure_after_access', 'config_before_failure', 'unauthorized_access', 'unknown_badges', 'multiple_devices_lost')),
  status text not null default 'new' check (status in ('new', 'investigating', 'confirmed', 'dismissed', 'resolved')),
  severity public.severity not null default 'warning',
  title text not null check (char_length(title) <= 200),
  report text not null default '',
  evidence jsonb not null default '[]'::jsonb check (jsonb_typeof(evidence) = 'array'),
  dedupe_key text not null,
  occurred_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, dedupe_key),
  unique (id, org_id)
);
create index if not exists security_cases_org_idx on public.security_cases (org_id, status, occurred_at desc);
create index if not exists security_cases_room_idx on public.security_cases (room_id);
create index if not exists security_cases_device_idx on public.security_cases (device_id);

-- People or accounts whose activity was close to the event. "possible" until an administrator decides.
create table if not exists public.security_case_people (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  case_id uuid not null,
  subject_type text not null check (subject_type in ('person', 'account', 'badge')),
  subject_id text not null check (char_length(subject_id) <= 80),
  name text not null check (char_length(name) <= 120),
  relevance text not null check (relevance in ('low', 'medium', 'high')),
  reasons jsonb not null default '[]'::jsonb check (jsonb_typeof(reasons) = 'array'),
  review text not null default 'possible' check (review in ('possible', 'cleared', 'confirmed')),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (case_id, subject_type, subject_id),
  foreign key (case_id, org_id) references public.security_cases(id, org_id) on delete cascade
);
create index if not exists security_case_people_org_idx on public.security_case_people (org_id, subject_type, subject_id);

-- What administrators did with a case. Only ever added to.
create table if not exists public.security_case_log (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  case_id uuid not null,
  actor_id uuid references auth.users(id) on delete set null,
  action text not null check (char_length(action) <= 60),
  note text check (char_length(note) <= 2000),
  created_at timestamptz not null default now(),
  foreign key (case_id, org_id) references public.security_cases(id, org_id) on delete cascade
);
create index if not exists security_case_log_case_idx on public.security_case_log (case_id, created_at);

-- Evidence stays as recorded, for the server too.
create or replace function public.guard_security_evidence() returns trigger language plpgsql set search_path = public as $$
begin
  if new.evidence is distinct from old.evidence or new.occurred_at <> old.occurred_at or new.report <> old.report
     or new.title <> old.title or new.kind <> old.kind or new.org_id <> old.org_id or new.created_at <> old.created_at then
    raise exception 'the evidence of a security case cannot be changed' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists security_cases_guard on public.security_cases;
create trigger security_cases_guard before update on public.security_cases for each row execute function public.guard_security_evidence();
create or replace function public.guard_security_log() returns trigger language plpgsql set search_path = public as $$
begin
  -- losing the account that wrote a line only clears its author
  if new.note is distinct from old.note or new.action <> old.action or new.case_id <> old.case_id or new.org_id <> old.org_id or new.created_at <> old.created_at then
    raise exception 'the history of a security case cannot be changed' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists security_case_log_guard on public.security_case_log;
create trigger security_case_log_guard before update on public.security_case_log for each row execute function public.guard_security_log();

drop trigger if exists device_configs_touch on public.device_configs;
create trigger device_configs_touch before update on public.device_configs for each row execute function public.touch_updated_at();

-- 4. Access: everything is written by the server API. Members read how a device is built; only owners and admins
--    read permissions and security cases.
alter table public.device_configs enable row level security;
alter table public.room_access_grants enable row level security;
alter table public.security_cases enable row level security;
alter table public.security_case_people enable row level security;
alter table public.security_case_log enable row level security;

drop policy if exists device_configs_select on public.device_configs;
create policy device_configs_select on public.device_configs for select to authenticated using (public.is_org_member(org_id));
-- the activity log is for every member, except what administrators did with a security case: those lines name people
drop policy if exists activity_log_select on public.activity_log;
create policy activity_log_select on public.activity_log for select to authenticated
  using (public.is_org_member(org_id) and (entity_type is distinct from 'security_case' or public.can_edit_org(org_id)));
do $$
declare t text;
begin
  foreach t in array array['room_access_grants', 'security_cases', 'security_case_people', 'security_case_log'] loop
    execute format('drop policy if exists %1$s_select on public.%1$s', t);
    execute format('create policy %1$s_select on public.%1$s for select to authenticated using (public.can_edit_org(org_id))', t);
  end loop;
  foreach t in array array['device_configs', 'room_access_grants', 'security_cases', 'security_case_people', 'security_case_log'] loop
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'security_cases') then
    alter publication supabase_realtime add table public.security_cases;
  end if;
end $$;
