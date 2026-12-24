-- Time-bucketed telemetry for charts. SECURITY INVOKER: RLS on telemetry applies to the caller.
create or replace function public.telemetry_series(p_sensor uuid, p_from timestamptz, p_to timestamptz, p_buckets integer default 240)
returns table (bucket timestamptz, avg_value double precision, min_value double precision, max_value double precision, samples integer)
language sql stable security invoker set search_path = public as $$
  with params as (
    select greatest(extract(epoch from (p_to - p_from)) / least(greatest(p_buckets, 10), 2000), 1) as step
  )
  select to_timestamp(floor(extract(epoch from t.recorded_at) / p.step) * p.step) as bucket,
         avg(t.value), min(t.value), max(t.value), count(*)::int
  from public.telemetry t, params p
  where t.sensor_id = p_sensor and t.recorded_at >= p_from and t.recorded_at < p_to
  group by 1 order by 1;
$$;
grant execute on function public.telemetry_series(uuid, timestamptz, timestamptz, integer) to authenticated;

-- Per-sensor statistics over a window (used by analytics and by the AI context builder via the service role).
create or replace function public.sensor_stats(p_org uuid, p_from timestamptz, p_to timestamptz)
returns table (sensor_id uuid, device_id uuid, metric text, samples integer, avg_value double precision,
               min_value double precision, max_value double precision, stddev_value double precision,
               first_at timestamptz, last_at timestamptz)
language sql stable security invoker set search_path = public as $$
  select t.sensor_id, t.device_id, s.metric, count(*)::int, avg(t.value), min(t.value), max(t.value),
         coalesce(stddev_samp(t.value), 0), min(t.recorded_at), max(t.recorded_at)
  from public.telemetry t join public.sensors s on s.id = t.sensor_id
  where t.org_id = p_org and t.recorded_at >= p_from and t.recorded_at < p_to
  group by t.sensor_id, t.device_id, s.metric;
$$;
grant execute on function public.sensor_stats(uuid, timestamptz, timestamptz) to authenticated;

-- Retention: called by the server once a day. Keeps 90 days of raw telemetry by default.
create or replace function public.prune_telemetry(p_keep_days integer default 90) returns bigint
language plpgsql security definer set search_path = public as $$
declare n bigint;
begin
  delete from public.telemetry where recorded_at < now() - make_interval(days => greatest(p_keep_days, 7));
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.prune_telemetry(integer) from public, anon, authenticated;
