-- One server at a time records the device messages.
--
-- The app can run in two places that share this database: online (Netlify) and on a computer (`npm run dev`). Both see the
-- same device messages, so without a lease every reading and alert would be stored twice. The holder renews it every few
-- seconds; when it stops, another server takes over. Only the server's own key can read or write this table.
create table if not exists public.server_lease (
  id text primary key,
  holder text,
  expires_at timestamptz not null default 'epoch'
);
insert into public.server_lease (id) values ('device-messages') on conflict (id) do nothing;
alter table public.server_lease enable row level security;
revoke all on public.server_lease from anon, authenticated;
grant all on public.server_lease to service_role;
