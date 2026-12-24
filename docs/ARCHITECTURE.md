# Echo Chamber: architecture

Echo Chamber is a multi-tenant monitoring platform for server rooms and technical spaces. ESP32 nodes publish sensor
readings over authenticated MQTT. A single Node service ingests the data, evaluates alert rules and stores everything in
Supabase (Postgres). The React dashboard reads through Row Level Security and receives live updates from Supabase Realtime.

```
 ESP32 node ──MQTT(S), per-device credentials──▶  API service (apps/server)
 device-sim                                        ├─ Aedes broker: authN, topic ACL, rate limit, LWT
                                                   ├─ Ingest: parse/validate → buffered inserts
                                                   ├─ AlertEngine: thresholds, offline, rate-of-change
                                                   ├─ REST API (Fastify): devices, firmware, AI, reports
                                                   └─ Groq client (server only)
                                                        │ service role
                                                        ▼
 Browser (apps/web) ◀── Realtime (RLS-filtered) ── Supabase: Auth · Postgres + RLS · Realtime
        └────────── REST/RPC with user JWT (RLS) ───────▲
        └────────── /api/* with user JWT ──▶ API service (checks membership again)
```

## Repository layout

| Path | Contents |
|---|---|
| `packages/shared` | Domain code shared by server and web: sensor registry, topic contract, payload parsing, alert evaluation, firmware static analysis, `echo_config.h` generator. |
| `apps/server` | Fastify API, embedded MQTT broker, ingest, alert engine, AI tools. One process. |
| `apps/web` | React 19 + Vite dashboard; three.js room scenes; uPlot charts. |
| `supabase/migrations` | Schema, RLS, triggers, RPCs. The source of truth for the database. |
| `firmware/echo-node` | Reference ESP32 firmware (contract v2), Wokwi diagram, example config. |
| `tools` | `device-sim.ts` (test harness), RLS tests (PGlite), helper scripts. |
| `firmware/original` | The original Wokwi sketch, unchanged, for reference. |

![System architecture](schematics/architecture.png)

## Tenancy and authorization

- **Workspace (`organizations`)** is the tenant. Users belong to workspaces through `organization_members` with the
  roles `owner`, `admin` (both can edit) or `viewer` (read only). Every tenant table has `org_id`, and child rows use
  composite foreign keys `(id, org_id)`, so a row can never point at another workspace's room, device or sensor.
- **RLS on every table.** Members can read their workspace. Owners and admins can write configuration (sites, rooms,
  room objects, alert rules, placement and descriptions). Telemetry, events, device identities, firmware, AI analyses,
  reports and the activity log are written only by the server with the service role.
- **Guard triggers** stop clients from changing fields that carry security or routing meaning, even when RLS allows
  the update: workspace slug, room slug, device name/slug/topic/room/connection/health, sensor metric, and every
  incident field except the status transitions `open → acknowledged → resolved` (with automatic actor and timestamps
  and an activity log entry).
- **Server API** re-checks membership on every request (`requireMember`). A non-member gets 404, not 403, so ids
  cannot be probed. The browser never holds the service key, the Groq key or any MQTT secret apart from the one-time
  device secret shown once after registration or rotation.
- **AI privacy.** Assistant tools take the workspace id from the authenticated request, never from the model. Chat
  history is loaded only for the same user and workspace. General chats are readable only by their author (RLS).
  Incident and device analyses are shared with the workspace.

## MQTT contract (v2)

```
echo/<workspace-slug>/<room-slug>/<device-slug>/<channel>
channel = temp | humidity | gas | leak | current | vibration | motion | door   (one metric per topic)
        | status   (retained; {"state":"online"|"offline"}; also the LWT)
        | events   (JSON {type, severity, detail, ...})
        | telemetry (legacy bundle {"temp":..,"hum":..}; still accepted)
        | config   (server → device only; {"topic_base": "..."})
```

- The workspace slug is chosen at sign-up, validated as `[a-z0-9-]`, and contains no email or personal data. It is
  immutable because every topic starts with it.
- **Identity comes from credentials, not the topic.** Each device has a random username (`dev_` + 20 hex characters)
  and a 32-byte secret stored as an scrypt hash. The broker resolves the device at CONNECT and authorizes every publish
  against that device's own topic base (and its retired aliases for 7 days after a rename or move). Anonymous clients,
  publishes outside the namespace, retained data, publishing to `config` and over-rate publishing are refused and logged.
  Repeated bad passwords lock the username out for a while.
- Devices may only subscribe to their own `config` topic. The broker never forwards device data to other clients.
- **Shared-broker mode** (`MQTT_MODE=hivemq`, `apps/server/src/hivemq.ts`): the API subscribes to `echo/+/+/+/+` on a
  public broker. Since the broker cannot authenticate devices, identity comes from a per-device HMAC-SHA256 signature
  over topic and body (`t` timestamp within 5 min, replay memory); unknown topics, unsigned and forged messages are
  dropped and logged. Readings are visible to anyone on that broker, so this mode is for demos, not production.
- Metric payloads: `23.4`, `"open"`, `{"v":23.4}` or `{"v":23.4,"ts":"ISO-8601"}`. Each value is checked against the
  sensor type's plausible range. A device timestamp more than 24 h away from server time is ignored (the receive time
  is used). Rejected payloads raise an `invalid_payload` device event, throttled to one per minute.
- **Uncalibrated sensors** (MQ-series gas) are stored and displayed as "% ADC", never as ppm.

## Data flow and storage

- `telemetry` holds raw readings (bigint id, sensor_id, value, recorded_at). Ingest buffers inserts and flushes every
  second with retry. `sensors.last_value/last_at/severity` and `devices.connection/health/last_seen_at` are kept
  current for fast dashboards.
- Charts call `telemetry_series(sensor, from, to, buckets)` (bucketed avg/min/max, `security invoker`, so RLS applies)
  for long ranges, and raw rows for ranges of 6 h or less.
- Retention: `prune_telemetry(days)` runs every 6 hours (`TELEMETRY_RETENTION_DAYS`, default 90). Incidents, events
  and reports are kept.

## Alert engine

Deterministic and server side. The AI never decides alerts.

- Per sensor rule: `warn_high/crit_high/warn_low/crit_low`, `hysteresis`, `bool_severity` for binary sensors,
  `max_delta_per_min` (rate of change), `cooldown_s`. Rule ordering is validated in the database and in the UI.
- One open incident per (device, sensor, kind). A unique partial index guarantees this even under concurrency.
  Repeated breaches increase `occurrences` and update the peak instead of creating new incidents.
- When the value returns inside the thresholds (with hysteresis), `condition_cleared_at` is set. If it stays clear for
  the cooldown, the incident auto-resolves. If it recurs within the cooldown, the same incident is reused.
- Offline detection: no data for `offline_after_s` raises a warning, and 5 × that duration escalates it to critical.
  Reconnecting resolves it.
- Device `health` is the maximum severity of its open incidents.

## Frontend

- Supabase JS client created at runtime from `/api/public-config` (publishable key only, PKCE auth).
- `WorkspaceProvider` loads the workspace and subscribes to Realtime `postgres_changes` for devices, sensors,
  incidents, events and telemetry. Realtime applies RLS, so a client only receives its own workspace's rows.
- Pages: Overview, Infrastructure (sites/rooms), Room (3D scene with layout editor and device placement), Devices
  (registration wizard with firmware analysis), Device (live charts, thresholds, MQTT, firmware, events, AI),
  Monitoring, Incidents, Assistant, Reports, Settings.
- The 3D scene renders on demand (only when something changes) and has a low-power mode (no shadows or antialiasing,
  lower pixel ratio). It is lazy-loaded, so three.js is only downloaded on room pages.

- Look: `lib/theme.ts` sets the accent and light or dark, `theme.css` derives every other colour from them. Components use the
  tokens only. The choice is saved in `profiles.preferences` and cached in the browser so that the first paint is right.
- Guided tour (`components/Tour.tsx`): twelve stops on the real pages, found by `data-tour` attributes. Progress is saved in
  `profiles.preferences.tour`.

## Device setup

- `packages/shared/src/boards.ts` is the only source for boards, parts, pins and wiring rules: the assistant, the server and
  `docs/BOARDS.md` all use it. The saved wiring is in `device_configs`.
- `apps/server/src/compiler.ts` compiles `firmware/echo-universal` with `arduino-cli`. Only known board names and whole pin
  numbers reach the compiler, never text from a user, and the compiler does not see the server's secrets.
- The program contains no secrets. The browser writes Wi-Fi, broker and key into a separate area of the board's memory
  (`settingsBlob`), so the Wi-Fi password never reaches the server.

## Room access and investigations

- `rooms.access_mode` (`open` or `restricted`) and `room_access_grants` say who may enter. A registered badge without
  permission is recorded as `badge_denied`. **The platform records; it does not lock doors.**
- `apps/server/src/security.ts` opens a `security_cases` row for repeated or suspicious combinations and lists the people who were
  near in time or place with the reason. Nobody is marked as involved automatically: only an owner or admin can do that, with a
  note. The evidence of a case cannot be changed afterwards.
- Cases, the people in them and their log lines are readable by owners and admins only (RLS), viewers do not see them.

## Security controls (summary)

| Area | Control |
|---|---|
| Secrets | `.env` is read only by the server and is gitignored. The browser gets the publishable key only. Device secrets are shown once and stored hashed. |
| DB | RLS on all tables, guard triggers, composite FKs, server-only writes for machine data, `security definer` functions with a fixed `search_path`. |
| API | JWT verification via Supabase Auth, membership check per request, zod validation, global and per-route rate limits (AI is stricter), security headers, CORS allow-list, uniform error format. |
| MQTT | Per-device auth, ACL, retain and config restrictions, rate limit, lockout, TLS listener, LWT. |
| Firmware upload | Extension allow-list, 512 KB limit, stored as text, analyzed with regular expressions only, never compiled or executed, secrets redacted before display. |
| AI | Server-side key, tools scoped to the workspace, chat history limited to the same user, output labelled, threshold suggestions need explicit approval. |
| Audit | `activity_log` written by triggers (sites, rooms, devices, rules, incident transitions) and by the API (device registration, secret rotation, deletion, reports). |

## Running online (Netlify)

`tools/build-online.mjs` builds the web app into static files and the API into one file, which Netlify runs as a server
(`apps/server/src/online.ts`). That server starts with the first request and sleeps a few minutes after the last one, so the
web app keeps `GET /api/live` open (`routes/live.ts`, `lib/live.ts`) and the server listens to the broker as long as at least
one such request is open. `netlify.toml` keeps settings and keys out of what is uploaded.

Several servers can share one database (online and a computer). `live.ts` lets only the holder of the lease in `server_lease`
record; the others wait and take over within seconds when it stops, or 20 s after it disappears. After a time when nobody
listened, silent devices get their normal time to answer before they count as offline, and no security case is opened for it.
Commands to a device still work then: the server opens a short connection to the broker for each.
