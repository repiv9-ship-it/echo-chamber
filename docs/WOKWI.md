# Running a device in Wokwi (shared HiveMQ broker)

This is the demo path: an ESP32 simulated on wokwi.com publishes through the public `broker.hivemq.com`
(TLS, port 8883) and Echo Chamber receives it. Verified: telemetry, a critical temperature
alert raised by moving the DHT22 slider, and door/motion events all arrived live.

## Server
`.env`: `MQTT_MODE=hivemq` and a `DEVICE_SIGNING_KEY` (64 hex characters, server only). `npm run dev`.
Settings → Integrations should show `broker.hivemq.com` and "Shared public broker".

## Steps
1. In Echo Chamber, register the device (or open it → MQTT → **Rotate**) and **download `echo_config.h`**.
   It contains the device's signing key, which is shown only at that moment.
2. Open https://wokwi.com/projects/new/esp32 and fill in the files from `firmware/echo-node/`:
   - `sketch.ino` ← contents of `echo-node.ino`
   - `diagram.json` ← `diagram.json` (ESP32, DHT22, PIR, door switch, MQ-2, OLED, LEDs, buzzer)
   - tab menu ▾ → **New file…** → `echo_config.h` ← the downloaded file
   - `libraries.txt`: `DHT sensor library`, `Adafruit SSD1306`, `Adafruit GFX Library`, `PubSubClient`
3. Press ▶. The serial monitor shows `shared broker mode: messages are signed` and `[MQTT] connected as dev_…`.
   The first connection waits 1–3 s for NTP time (signed messages need a real clock). Wokwi runs the ESP32
   slower than real time, so the firmware re-syncs NTP every 15 s and the platform accepts up to 5 min of clock
   difference; without that, messages were rejected as "stale" after a few minutes (found while testing).
4. Click the DHT22 in the simulation and drag the temperature above the critical threshold: the device page,
   the 3D room and Incidents update within a few seconds. Toggle the slide switch for the door, click the PIR for motion.

## Security notes (say this in the demo)
- Anyone can publish on a public broker, so the platform accepts only messages signed with the device's key
  (HMAC-SHA256 over topic + body, with a timestamp; old or replayed messages are rejected). A fake reading
  published by someone else appears in the device's Events as a rejected payload and never reaches the data.
- Anyone who knows the topic names can **read** the readings. Use a private broker for real deployments.
- **Do not save or share the Wokwi project publicly while it contains `echo_config.h`**: Wokwi projects are
  public, and the file holds the signing key. If it was shared, rotate the device secret.

## Demo tips

- Keep the Wokwi tab visible (for example Wokwi and Echo Chamber in two windows side by side). Chrome slows a
  background tab down, and the simulation then runs at 15–20 % of real speed, so readings arrive much less often.
- Change the DHT22 temperature above the critical threshold to show an alert opening live; open the door switch to
  show a warning. Both appear on the Overview dashboard, the device page and in the 3D room within seconds.

- To test several devices, open one Wokwi tab per device. Keep the tab you are watching in front: Chrome slows the
  others down, so they report less often and may show as offline for a while.

## Using your own sketch (recommended for the demo)

Right after registering (or later: Device page → MQTT → **Device code**), download the files: `<device>.ino`,
`libraries.txt` and `diagram.json`. It is your reference sketch with only the device
id and topics changed; paste it as `sketch.ino` in Wokwi (no `echo_config.h` needed). This needs
`MQTT_ACCEPT_UNSIGNED=true` on the server. Note: while the Wokwi tab is in the background the simulation is so slow
that the MQTT connection may drop and reconnect; keep the tab visible.

## Badge scans (NFC entry log)

The generated device code and `diagram.json` include an **MFRC522 RFID reader** (Wokwi part `board-mfrc522`) on SPI:
SDA/SS=GPIO5, RST=GPIO4, SCK=GPIO18, MISO=GPIO19, MOSI=GPIO23, 3.3V and GND. `libraries.txt` lists `MFRC522`.

1. Download the device code (Device page → MQTT → **Device code**): the serial monitor shows
   `[BADGE] MFRC522 reader ready` at start-up (or `MFRC522 not found` when the reader is not wired).
2. Click the reader in the running simulation to present a tag; the device sends a `badge_scan` event with its UID.
   You can also type `scan 04A1B2C3` in the serial monitor input.
3. Open **Access Log** in Echo Chamber: the first scan of an unknown card appears as *Unknown badge* with a
   **Register** button. Register it with a name; from then on each scan of that card switches the person between
   *entered* and *left* for the room of that device.

Use a different UID per person (4–32 hex digits). The same card is ignored for 3 s after a scan (card held on the
reader). On real hardware, wire the RC522 the same way.

**Access hours.** When the room's door has access hours (Device → Alerts → Access hours), a badge entry outside
them is logged with an *outside access hours* tag, and the room gets a "Room occupied outside access hours" alert
(critical by default, so it is pushed to phones) that names who is inside. It clears when the last person badges out.

**Test reset.** `npx tsx tools/backup-org.ts <org>` then `npx tsx tools/reset-demo.mts <org> backups/<file>.json --yes`
deletes and recreates every room and device from the backup (same names and MQTT topics, so Wokwi projects keep
working), sets Mon–Fri 08:00–18:00 access hours on each door and adds five test employees, one per card of Wokwi's
reader: Blue Card 01020304 (Test Owner), Green Card 11223344 (Sara Ben Ali), Yellow Card 55667788 (Youssef Trabelsi),
Red Card AABBCCDD (Meriem Haddad), Key Fob C0FFEE99 (Karim Jaziri). The NFC Tag (04112233445566) is left unregistered
to test *Unknown badge*.

Use a different UID per person (4–32 hex digits). The same card is ignored for 3 s after a scan (card held on the
reader). On real hardware set `ENABLE_RC522 1`, wire an RC522 (SS=GPIO5, RST=GPIO4, SCK=18, MISO=19, MOSI=23) and add
`MFRC522` to `libraries.txt`.
