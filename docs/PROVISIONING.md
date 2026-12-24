# Device provisioning

> New devices are easiest with the setup assistant in the app, see [BOARDS.md](BOARDS.md). This page describes the manual way with
> the reference firmware `firmware/echo-node`, for your own sketches and for Wokwi.

## 1. Register the device (dashboard)

Devices → **Register device**. Optionally upload the existing firmware (`.ino`, `.cpp`, `.h` or `.json`, max 512 KB) first:
it is analyzed statically (never compiled or executed) to detect sensors, pins, MQTT usage, hard-coded secrets and
topics, and the detected sensors are pre-selected. Choose a name and a room, confirm the sensors, and register.

The platform then creates:

| Item | Value |
|---|---|
| MQTT username | `dev_` + 20 hex characters (random, contains nothing personal) |
| MQTT secret | 32 random bytes, **shown once**; only an scrypt hash is stored |
| Topic base | `echo/<workspace-slug>/<room-slug>/<device-slug>` |
| `echo_config.h` | Generated header with all of the above plus broker host/port/TLS and sensor flags |

Download `echo_config.h` immediately: the secret cannot be shown again. If it is lost, use **Rotate secret** on the
device's MQTT tab (the old secret stops working at once and connected sessions are dropped).

## 2. Flash the firmware

1. Copy `firmware/echo-node/echo-node.ino` and the downloaded `echo_config.h` into one sketch folder
   (Arduino IDE: folder name = sketch name; Wokwi: rename the sketch to `sketch.ino` and add `echo_config.h` as a file).
2. Set `ECHO_WIFI_SSID` / `ECHO_WIFI_PASS` in `echo_config.h`. Wi-Fi credentials never go to the platform.
3. Libraries (`firmware/echo-node/libraries.txt`): DHT sensor library, Adafruit SSD1306, Adafruit GFX, PubSubClient.
4. Wiring is unchanged from the original node (`firmware/echo-node/diagram.json`).
5. **Never commit `echo_config.h`** (it is gitignored under `firmware/`).

The firmware refuses to compile if the config is missing, from another contract version, enables sensors it does not
implement (leak, current, vibration), or enables TLS without a CA certificate.

### TLS

With `ECHO_MQTT_TLS 1` the node uses `WiFiClientSecure` and verifies the broker against `ECHO_MQTT_CA_CERT`.
Set `MQTT_TLS_CA_FILE` on the server and the CA is embedded into every generated config automatically
(for Let's Encrypt brokers use ISRG Root X1). `ECHO_MQTT_TLS_INSECURE` disables verification and is for testing only.

### Wokwi

Wokwi's simulated ESP32 reaches the internet, not your `localhost`. To test with Wokwi, run the API where it has a
public address (or expose the MQTT port with a TCP tunnel), set `MQTT_PUBLIC_HOST`/`MQTT_PORT` accordingly and
regenerate the config. Without that, use `npm run sim` locally: it speaks exactly the same protocol.

## 3. What the device publishes

| Topic | Payload | Notes |
|---|---|---|
| `<base>/temp`, `/humidity` | `{"v":23.4,"ts":"2026-…Z"}` | every `ECHO_TELEMETRY_INTERVAL_MS`; `ts` only once NTP is synced |
| `<base>/door` | `{"v":"open"}` / `"closed"` | on change and periodically |
| `<base>/motion` | `{"v":true}` | on change and periodically |
| `<base>/gas` | `{"v":37.5}` | MQ-2 only; **% of ADC range, uncalibrated, not ppm** |
| `<base>/status` | `{"state":"online"}` retained; LWT `{"state":"offline"}` | |
| `<base>/events` | `{"type":"door_opened","severity":"info",…}` | buffered on the device (24 entries) while offline |
| `<base>/config` | subscribed; `{"topic_base":"echo/…"}` | server → device |

Local alerting (LEDs, buzzer, OLED) still runs on the device with its own thresholds and works without the network.
The platform evaluates its own thresholds, which you edit on the device's **Thresholds** tab.

## 4. Renaming or moving a device

Renaming a device or moving it to another room changes its topic base. The platform:

1. stores the new base and keeps the old one as an accepted alias for 7 days;
2. publishes `{"topic_base": "<new>"}` (retained) on the old `<old>/config` topic;
3. the node saves the new base in NVS, disconnects cleanly and reconnects on the new topics.

A node that was offline during the change still connects on the old base, subscribes to the old config topic, and
receives the update then. After 7 days the old base is refused: download a fresh `echo_config.h`.
A newly generated `echo_config.h` always takes precedence over a base stored in NVS.

## 5. Troubleshooting

| Symptom | Cause |
|---|---|
| OLED shows `MQTT:AUTH`, serial `credentials rejected` | Wrong or rotated secret, or device deleted. The node backs off for 5 minutes between attempts. |
| Device stays "Never connected" | Broker host/port unreachable from the device (`localhost` from Wokwi, firewall, wrong `MQTT_PUBLIC_HOST`). |
| "Invalid payload" events | Non-numeric or out-of-range values; see the event detail. |
| Values but no incidents | No alert rule set for the sensor yet (Thresholds tab). |
