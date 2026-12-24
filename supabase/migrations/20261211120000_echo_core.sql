-- Echo Chamber 2.0: core multi-tenant schema.
-- Additive only: it creates new tables and drops nothing. Safe to run on a project that holds the v1 tables
-- (devices/sensors/... from v1 are renamed to *_v1 below only if they exist with the old shape).

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- preserve v1 tables (if present)
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='devices' and column_name='owner_id') then
    alter table public.devices rename to devices_v1;
  end if;
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='sensors' and column_name='owner_id') then
    alter table public.sensors rename to sensors_v1;
  end if;
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='mqtt_topics' and column_name='owner_id') then
    alter table public.mqtt_topics rename to mqtt_topics_v1;
  end if;
end $$;

-- ---------------------------------------------------------------- enums
do $$ begin
  create type public.member_role as enum ('owner', 'admin', 'viewer');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.severity as enum ('normal', 'warning', 'critical');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.incident_status as enum ('open', 'acknowledged', 'resolved');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.connection_state as enum ('never_connected', 'online', 'offline');
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------- helpers
create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

-- ---------------------------------------------------------------- profiles
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text check (char_length(full_name) <= 120),
  preferences jsonb not null default '{}'::jsonb,
  default_org_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger profiles_touch before update on public.profiles for each row execute function public.touch_updated_at();

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, left(coalesce(new.raw_user_meta_data->>'full_name', ''), 120))
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------- organizations (tenant = MQTT namespace)
create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  slug text not null unique check (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$'),
  settings jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger organizations_touch before update on public.organizations for each row execute function public.touch_updated_at();

create table public.organization_members (
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.member_role not null default 'viewer',
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index organization_members_user_idx on public.organization_members (user_id);

alter table public.profiles add constraint profiles_default_org_fk foreign key (default_org_id) references public.organizations(id) on delete set null;

-- Membership checks. SECURITY DEFINER so policies on organization_members don't recurse.
create or replace function public.is_org_member(p_org uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.organization_members m where m.org_id = p_org and m.user_id = auth.uid());
$$;
create or replace function public.can_edit_org(p_org uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.organization_members m where m.org_id = p_org and m.user_id = auth.uid() and m.role in ('owner','admin'));
$$;
revoke all on function public.is_org_member(uuid), public.can_edit_org(uuid) from public, anon;
grant execute on function public.is_org_member(uuid), public.can_edit_org(uuid) to authenticated;

-- Creating a workspace: atomically creates the org and the owner membership.
create or replace function public.create_organization(p_name text, p_slug text) returns public.organizations
language plpgsql security definer set search_path = public as $$
declare o public.organizations;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  if (select count(*) from public.organization_members where user_id = auth.uid() and role = 'owner') >= 5 then
    raise exception 'workspace limit reached' using errcode = 'P0001';
  end if;
  if p_slug in ('admin','api','system','sys','echo','all','null','undefined') then
    raise exception 'slug is reserved' using errcode = '23514';
  end if;
  insert into public.organizations (name, slug, created_by) values (trim(p_name), lower(p_slug), auth.uid()) returning * into o;
  insert into public.organization_members (org_id, user_id, role) values (o.id, auth.uid(), 'owner');
  update public.profiles set default_org_id = coalesce(default_org_id, o.id) where id = auth.uid();
  return o;
end $$;
revoke all on function public.create_organization(text, text) from public, anon;
grant execute on function public.create_organization(text, text) to authenticated;

-- ---------------------------------------------------------------- infrastructure
create table public.sites (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  address text check (char_length(address) <= 200),
  description text check (char_length(description) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index sites_org_idx on public.sites (org_id);
create trigger sites_touch before update on public.sites for each row execute function public.touch_updated_at();

create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  site_id uuid references public.sites(id) on delete set null,
  name text not null check (char_length(name) between 1 and 80),
  slug text not null check (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$'),
  description text check (char_length(description) <= 1000),
  width_m numeric(6,2) not null default 10 check (width_m between 2 and 200),
  depth_m numeric(6,2) not null default 8 check (depth_m between 2 and 200),
  height_m numeric(5,2) not null default 3 check (height_m between 2 and 20),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, slug),
  unique (id, org_id)
);
create index rooms_site_idx on public.rooms (site_id);
create trigger rooms_touch before update on public.rooms for each row execute function public.touch_updated_at();

-- Room layout: racks, servers, network gear, desks, doors, windows... positioned in metres.
create table public.room_objects (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  room_id uuid not null,
  kind text not null check (kind in ('rack','server','network','workstation','desk','door','window','cooling','ups','cabinet','pillar')),
  label text check (char_length(label) <= 80),
  x numeric(7,3) not null default 0, y numeric(7,3) not null default 0, z numeric(7,3) not null default 0,
  rotation_y numeric(7,4) not null default 0,
  width_m numeric(6,3), depth_m numeric(6,3), height_m numeric(6,3),
  props jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (room_id, org_id) references public.rooms(id, org_id) on delete cascade
);
create index room_objects_room_idx on public.room_objects (room_id);
create trigger room_objects_touch before update on public.room_objects for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------- devices
create table public.firmware_versions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  device_id uuid,
  filename text not null check (char_length(filename) <= 120),
  size_bytes integer not null check (size_bytes between 1 and 524288),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  content_redacted text not null,
  analysis jsonb not null,
  uploaded_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index firmware_versions_device_idx on public.firmware_versions (device_id, created_at desc);

create table public.devices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  room_id uuid references public.rooms(id) on delete set null,
  name text not null check (char_length(name) between 1 and 80),
  slug text not null check (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$'),
  description text check (char_length(description) <= 500),
  hardware text check (char_length(hardware) <= 80),
  mqtt_username text not null unique,
  topic_base text not null unique,
  connection public.connection_state not null default 'never_connected',
  health public.severity not null default 'normal',
  last_seen_at timestamptz,
  last_connected_at timestamptz,
  firmware_version_id uuid references public.firmware_versions(id) on delete set null,
  offline_after_s integer not null default 120 check (offline_after_s between 30 and 86400),
  -- placement in its room (metres; y = height above floor)
  placed boolean not null default false,
  pos_x numeric(7,3) not null default 0, pos_y numeric(7,3) not null default 1, pos_z numeric(7,3) not null default 0,
  rotation_y numeric(7,4) not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, slug),
  unique (id, org_id)
);
create index devices_org_idx on public.devices (org_id);
create index devices_room_idx on public.devices (room_id);
create trigger devices_touch before update on public.devices for each row execute function public.touch_updated_at();
alter table public.firmware_versions add constraint firmware_versions_device_fk foreign key (device_id) references public.devices(id) on delete cascade;

-- Server-only: hashed MQTT secrets. RLS on with no policies = invisible to every client role.
create table public.device_credentials (
  device_id uuid primary key references public.devices(id) on delete cascade,
  secret_hash text not null,
  created_at timestamptz not null default now(),
  rotated_at timestamptz
);

-- Topic routing history: the current topic plus retired aliases (kept so renames never orphan history).
create table public.mqtt_topics (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  device_id uuid not null,
  topic_base text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  retired_at timestamptz,
  foreign key (device_id, org_id) references public.devices(id, org_id) on delete cascade
);
create unique index mqtt_topics_active_uidx on public.mqtt_topics (topic_base) where active;
create index mqtt_topics_device_idx on public.mqtt_topics (device_id);

create table public.sensors (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  device_id uuid not null,
  metric text not null check (metric ~ '^[a-z0-9_]{1,32}$'),
  label text check (char_length(label) <= 80),
  hardware text check (char_length(hardware) <= 80),
  enabled boolean not null default true,
  last_value double precision,
  last_at timestamptz,
  severity public.severity not null default 'normal',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (device_id, metric),
  foreign key (device_id, org_id) references public.devices(id, org_id) on delete cascade
);
create index sensors_org_idx on public.sensors (org_id);
create trigger sensors_touch before update on public.sensors for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------- telemetry & events (server-written)
create table public.telemetry (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  device_id uuid not null references public.devices(id) on delete cascade,
  sensor_id uuid not null references public.sensors(id) on delete cascade,
  value double precision not null,
  recorded_at timestamptz not null,
  received_at timestamptz not null default now()
);
create index telemetry_sensor_time_idx on public.telemetry (sensor_id, recorded_at desc);
create index telemetry_org_time_idx on public.telemetry (org_id, recorded_at desc);
create index telemetry_device_time_idx on public.telemetry (device_id, recorded_at desc);

create table public.device_events (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  device_id uuid references public.devices(id) on delete cascade,
  type text not null check (char_length(type) <= 48),
  severity text not null default 'info' check (severity in ('info','warning','critical')),
  message text check (char_length(message) <= 500),
  data jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now()
);
create index device_events_org_time_idx on public.device_events (org_id, occurred_at desc);
create index device_events_device_time_idx on public.device_events (device_id, occurred_at desc);

-- ---------------------------------------------------------------- alerting
create table public.alert_rules (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  sensor_id uuid not null unique references public.sensors(id) on delete cascade,
  enabled boolean not null default true,
  warn_high double precision, crit_high double precision,
  warn_low double precision, crit_low double precision,
  hysteresis double precision not null default 0 check (hysteresis >= 0),
  bool_severity public.severity,
  -- rate of change: |Δvalue| per minute that raises a warning
  max_delta_per_min double precision check (max_delta_per_min > 0),
  cooldown_s integer not null default 300 check (cooldown_s between 0 and 86400),
  notify jsonb not null default '{"in_app": true}'::jsonb,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (crit_high is null or warn_high is null or crit_high >= warn_high),
  check (crit_low is null or warn_low is null or crit_low <= warn_low)
);
create index alert_rules_org_idx on public.alert_rules (org_id);
create trigger alert_rules_touch before update on public.alert_rules for each row execute function public.touch_updated_at();

create table public.incidents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  device_id uuid references public.devices(id) on delete cascade,
  sensor_id uuid references public.sensors(id) on delete set null,
  room_id uuid references public.rooms(id) on delete set null,
  kind text not null check (kind in ('threshold','offline','rate_of_change','device_event')),
  severity public.severity not null check (severity <> 'normal'),
  peak_severity public.severity not null,
  status public.incident_status not null default 'open',
  title text not null check (char_length(title) <= 200),
  detail text check (char_length(detail) <= 1000),
  first_value double precision, last_value double precision, peak_value double precision,
  occurrences integer not null default 1,
  opened_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  condition_cleared_at timestamptz,
  acknowledged_at timestamptz, acknowledged_by uuid references auth.users(id) on delete set null,
  resolved_at timestamptz, resolved_by uuid references auth.users(id) on delete set null,
  resolution_note text check (char_length(resolution_note) <= 1000),
  ai_summary text,
  updated_at timestamptz not null default now()
);
-- One ongoing incident per (device, sensor, kind): the deduplication guarantee.
create unique index incidents_one_open_uidx on public.incidents (device_id, coalesce(sensor_id, '00000000-0000-0000-0000-000000000000'::uuid), kind) where status <> 'resolved';
create index incidents_org_status_idx on public.incidents (org_id, status, opened_at desc);
create trigger incidents_touch before update on public.incidents for each row execute function public.touch_updated_at();

-- AI-proposed thresholds. Never active until a user approves them.
create table public.threshold_suggestions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  sensor_id uuid not null references public.sensors(id) on delete cascade,
  proposed jsonb not null,
  rationale text,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create index threshold_suggestions_org_idx on public.threshold_suggestions (org_id, status);

-- ---------------------------------------------------------------- AI & reports
create table public.ai_analyses (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  scope text not null check (scope in ('chat','incident','device','room','organization')),
  subject_id uuid,
  conversation_id uuid,
  question text check (char_length(question) <= 2000),
  answer text not null,
  model text,
  context jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index ai_analyses_org_idx on public.ai_analyses (org_id, created_at desc);
create index ai_analyses_conv_idx on public.ai_analyses (conversation_id, created_at);

create table public.reports (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  title text not null check (char_length(title) <= 200),
  kind text not null check (kind in ('daily','weekly','incident','custom')),
  period_start timestamptz not null,
  period_end timestamptz not null,
  data jsonb not null,
  narrative text,
  model text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index reports_org_idx on public.reports (org_id, created_at desc);

create table public.activity_log (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  action text not null check (char_length(action) <= 64),
  entity_type text check (char_length(entity_type) <= 32),
  entity_id uuid,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index activity_log_org_idx on public.activity_log (org_id, created_at desc);

-- ---------------------------------------------------------------- audit triggers for user edits
create or replace function public.log_activity() returns trigger
language plpgsql security definer set search_path = public as $$
declare rec record; act text;
begin
  if auth.uid() is null then return coalesce(new, old); end if; -- server/service writes log explicitly
  rec := coalesce(new, old);
  act := lower(tg_op) || '_' || tg_table_name;
  insert into public.activity_log (org_id, actor_id, action, entity_type, entity_id, details)
  values (rec.org_id, auth.uid(), act, tg_table_name, rec.id,
    case when tg_op = 'UPDATE' then jsonb_build_object('name', to_jsonb(new)->>'name') else jsonb_build_object('name', to_jsonb(rec)->>'name') end);
  return coalesce(new, old);
end $$;
create trigger sites_log after insert or update or delete on public.sites for each row execute function public.log_activity();
create trigger rooms_log after insert or update or delete on public.rooms for each row execute function public.log_activity();
create trigger devices_log after update or delete on public.devices for each row execute function public.log_activity();
create trigger alert_rules_log after insert or update or delete on public.alert_rules for each row execute function public.log_activity();

-- ---------------------------------------------------------------- integrity guards
-- Users may update placement / description / offline timeout of a device directly. Name and room changes
-- re-route MQTT topics, so they go through the server API.
create or replace function public.guard_device_update() returns trigger language plpgsql as $$
begin
  if auth.uid() is not null and (
    new.org_id <> old.org_id or new.name <> old.name or new.mqtt_username <> old.mqtt_username or new.topic_base <> old.topic_base
    or new.slug <> old.slug or new.room_id is distinct from old.room_id
    or new.connection <> old.connection or new.health <> old.health
    or new.last_seen_at is distinct from old.last_seen_at or new.last_connected_at is distinct from old.last_connected_at
  ) then
    raise exception 'name, routing, room and status fields are managed by the server API' using errcode = '42501';
  end if;
  return new;
end $$;

-- Room slugs are part of MQTT topics: renaming a room keeps its slug.
create or replace function public.guard_room_update() returns trigger language plpgsql as $$
begin
  if auth.uid() is not null and (new.slug <> old.slug or new.org_id <> old.org_id) then
    raise exception 'room slug is managed by the server API' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger rooms_guard before update on public.rooms for each row execute function public.guard_room_update();
create trigger devices_guard before update on public.devices for each row execute function public.guard_device_update();

create or replace function public.guard_sensor_update() returns trigger language plpgsql as $$
begin
  if auth.uid() is not null and (new.org_id <> old.org_id or new.device_id <> old.device_id or new.metric <> old.metric
    or new.last_value is distinct from old.last_value or new.last_at is distinct from old.last_at or new.severity <> old.severity) then
    raise exception 'sensor identity and live values are managed by the server' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger sensors_guard before update on public.sensors for each row execute function public.guard_sensor_update();

-- Incidents: users may only acknowledge / resolve / annotate.
create or replace function public.guard_incident_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return new; end if;
  if new.org_id <> old.org_id or new.device_id is distinct from old.device_id or new.sensor_id is distinct from old.sensor_id
     or new.kind <> old.kind or new.severity <> old.severity or new.peak_severity <> old.peak_severity
     or new.title <> old.title or new.detail is distinct from old.detail or new.opened_at <> old.opened_at
     or new.last_value is distinct from old.last_value or new.peak_value is distinct from old.peak_value
     or new.occurrences <> old.occurrences or new.ai_summary is distinct from old.ai_summary then
    raise exception 'only status and resolution fields can be changed' using errcode = '42501';
  end if;
  if new.status = 'acknowledged' and old.status = 'open' then
    new.acknowledged_at := now(); new.acknowledged_by := auth.uid();
  elsif new.status = 'resolved' and old.status <> 'resolved' then
    new.resolved_at := now(); new.resolved_by := auth.uid();
    new.acknowledged_at := coalesce(old.acknowledged_at, now()); new.acknowledged_by := coalesce(old.acknowledged_by, auth.uid());
  elsif new.status <> old.status then
    raise exception 'invalid incident transition % -> %', old.status, new.status using errcode = '42501';
  else
    new.acknowledged_at := old.acknowledged_at; new.acknowledged_by := old.acknowledged_by;
    new.resolved_at := old.resolved_at; new.resolved_by := old.resolved_by;
  end if;
  insert into public.activity_log (org_id, actor_id, action, entity_type, entity_id, details)
  values (new.org_id, auth.uid(), 'incident_' || new.status, 'incident', new.id, jsonb_build_object('title', new.title, 'note', new.resolution_note));
  return new;
end $$;
create trigger incidents_guard before update on public.incidents for each row execute function public.guard_incident_update();

-- ---------------------------------------------------------------- RLS
alter table public.profiles enable row level security;
alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
alter table public.sites enable row level security;
alter table public.rooms enable row level security;
alter table public.room_objects enable row level security;
alter table public.firmware_versions enable row level security;
alter table public.devices enable row level security;
alter table public.device_credentials enable row level security;
alter table public.mqtt_topics enable row level security;
alter table public.sensors enable row level security;
alter table public.telemetry enable row level security;
alter table public.device_events enable row level security;
alter table public.alert_rules enable row level security;
alter table public.incidents enable row level security;
alter table public.threshold_suggestions enable row level security;
alter table public.ai_analyses enable row level security;
alter table public.reports enable row level security;
alter table public.activity_log enable row level security;

create policy profiles_self_select on public.profiles for select to authenticated using (id = (select auth.uid()));
create policy profiles_self_update on public.profiles for update to authenticated using (id = (select auth.uid()))
  with check (id = (select auth.uid()) and (default_org_id is null or public.is_org_member(default_org_id)));

create policy orgs_member_select on public.organizations for select to authenticated using (public.is_org_member(id));
create policy orgs_admin_update on public.organizations for update to authenticated using (public.can_edit_org(id)) with check (public.can_edit_org(id));
-- slug is the MQTT namespace: immutable from the client
create or replace function public.guard_org_update() returns trigger language plpgsql as $$
begin
  if auth.uid() is not null and new.slug <> old.slug then raise exception 'workspace slug cannot be changed' using errcode = '42501'; end if;
  return new;
end $$;
create trigger organizations_guard before update on public.organizations for each row execute function public.guard_org_update();

create policy members_select on public.organization_members for select to authenticated using (public.is_org_member(org_id));

-- Generic per-table policies: members read, owners/admins write.
do $$
declare t text;
begin
  foreach t in array array['sites','rooms','room_objects','alert_rules'] loop
    execute format('create policy %1$s_select on public.%1$s for select to authenticated using (public.is_org_member(org_id))', t);
    execute format('create policy %1$s_insert on public.%1$s for insert to authenticated with check (public.can_edit_org(org_id))', t);
    execute format('create policy %1$s_update on public.%1$s for update to authenticated using (public.can_edit_org(org_id)) with check (public.can_edit_org(org_id))', t);
    execute format('create policy %1$s_delete on public.%1$s for delete to authenticated using (public.can_edit_org(org_id))', t);
  end loop;
  -- read-only for clients (writes go through the server API with the service role)
  foreach t in array array['firmware_versions','mqtt_topics','telemetry','device_events','reports','activity_log'] loop
    execute format('create policy %1$s_select on public.%1$s for select to authenticated using (public.is_org_member(org_id))', t);
  end loop;
end $$;

-- alert rules must target a sensor of the same org
create or replace function public.guard_rule_sensor() returns trigger language plpgsql as $$
begin
  if not exists (select 1 from public.sensors s where s.id = new.sensor_id and s.org_id = new.org_id) then
    raise exception 'sensor does not belong to this workspace' using errcode = '42501';
  end if;
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  return new;
end $$;
create trigger alert_rules_guard before insert or update on public.alert_rules for each row execute function public.guard_rule_sensor();

create policy devices_select on public.devices for select to authenticated using (public.is_org_member(org_id));
create policy devices_update on public.devices for update to authenticated using (public.can_edit_org(org_id)) with check (public.can_edit_org(org_id));
create policy devices_delete on public.devices for delete to authenticated using (public.can_edit_org(org_id));

create policy sensors_select on public.sensors for select to authenticated using (public.is_org_member(org_id));
create policy sensors_update on public.sensors for update to authenticated using (public.can_edit_org(org_id)) with check (public.can_edit_org(org_id));

create policy incidents_select on public.incidents for select to authenticated using (public.is_org_member(org_id));
create policy incidents_update on public.incidents for update to authenticated using (public.can_edit_org(org_id)) with check (public.can_edit_org(org_id));

create policy suggestions_select on public.threshold_suggestions for select to authenticated using (public.is_org_member(org_id));
-- Free-form assistant chats are private to their author; incident/device analyses are shared with the workspace.
create policy ai_analyses_select on public.ai_analyses for select to authenticated
  using (public.is_org_member(org_id) and (scope <> 'chat' or created_by = (select auth.uid())));

-- ---------------------------------------------------------------- grants
revoke all on all tables in schema public from anon;
grant usage on schema public to authenticated;
grant select on all tables in schema public to authenticated;
grant insert, update, delete on public.sites, public.rooms, public.room_objects, public.alert_rules to authenticated;
grant update on public.profiles, public.organizations, public.devices, public.sensors, public.incidents to authenticated;
grant delete on public.devices to authenticated;
revoke all on public.device_credentials from authenticated, anon;

-- ---------------------------------------------------------------- realtime
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.telemetry, public.devices, public.sensors, public.incidents, public.device_events;
  end if;
end $$;
