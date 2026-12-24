-- Room plans (2D editor): room outline, floor and wall finish, named areas; furniture from the catalogue.
-- Additive only: no data is changed or removed. Safe to run more than once.

-- 1. rooms.plan holds the drawn plan. An empty object means "plain rectangle of width_m x depth_m".
--    { v: 1,
--      outline?: [[x, z], ...]          metres from the room centre, 3..64 corners
--      floor?:   'carpet-grey' | 'oak' | 'concrete' | 'tile-dark' | ...   (floor finish key)
--      wall?:    'solid' | 'glass' | 'half' | 'none'
--      areas?:   [{ id, name, color, pts: [[x, z], ...] }] }
alter table public.rooms add column if not exists plan jsonb not null default '{}'::jsonb;
alter table public.rooms drop constraint if exists rooms_plan_shape;
alter table public.rooms add constraint rooms_plan_shape check (
  jsonb_typeof(plan) = 'object'
  and pg_column_size(plan) <= 65536
  and (not plan ? 'outline' or (jsonb_typeof(plan->'outline') = 'array' and jsonb_array_length(plan->'outline') between 3 and 64))
  and (not plan ? 'areas' or (jsonb_typeof(plan->'areas') = 'array' and jsonb_array_length(plan->'areas') <= 50))
);

-- 2. room_objects.kind gains 'item': a piece from the furniture catalogue, its id in props.item.
alter table public.room_objects drop constraint if exists room_objects_kind_check;
alter table public.room_objects add constraint room_objects_kind_check check (
  kind in ('rack','server','network','workstation','desk','door','window','cooling','ups','cabinet','pillar','item')
);
alter table public.room_objects drop constraint if exists room_objects_item_ref;
alter table public.room_objects add constraint room_objects_item_ref check (
  kind <> 'item' or coalesce(props->>'item', '') ~ '^[a-z0-9][a-z0-9-]{0,63}$'
);
