# Echo Chamber

**Monitoring for server rooms with the ESP32.** Sensors measure temperature, humidity, gas, motion and the door. A badge
reader logs who enters. A web app shows it all live in a 3D view of the room, raises alerts, sends critical ones to your
phone, and answers questions with an AI assistant.

| | |
|---|---|
| **Made by** | **Ahmed Zouaghi** and **Mira Brahmi** |
| **Project** | ESP32 IoT course project |
| **Online app** | <https://echo-chamber-iot.netlify.app> |
| **Simulation (Wokwi)** | [Open the simulation](https://wokwi.com/projects/484307935386131457) and press ▶ |
| **Schematics** | [PDF](docs/schematics/schematics.pdf) · [wiring](docs/schematics/wiring.svg) · [architecture](docs/schematics/architecture.svg) |

![System architecture](docs/schematics/architecture.png)

## What is in it

- **Device**: ESP32 with DHT22, PIR, door contact, MQ-2, MFRC522 badge reader, OLED screen, LEDs and buzzer. It raises
  its own local alarm even without a network, and keeps events in a queue until the connection is back.
- **Rooms in 3D**: draw a room, or build it from photos, and place the furniture and devices.
- **Alerts**: limits per sensor, fast changes, devices that stop answering, doors opened outside access hours.
- **Access log**: who entered and left, unknown badges, rooms with restricted access.
- **AI assistant and reports**: works only with the data of your own workspace.
- **Device setup**: pick a board and its parts, get the wiring, and write the program over USB from the browser.

## Start the app on your computer

You need [Node.js](https://nodejs.org) 22 or newer and a free [Supabase](https://supabase.com) project (the database and accounts).

**1. Install**

```
git clone https://github.com/repiv9-ship-it/echo-chamber.git
cd echo-chamber
npm install
```

**2. Create the database.** In Supabase, open *SQL Editor*, paste all of [`supabase/setup.sql`](supabase/setup.sql) and press *Run*.

**3. Fill in the settings.** Copy `.env.example` to `.env`, then set:

| Setting | Where to find it |
|---|---|
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Supabase → *Project Settings* → *API Keys* |
| `GROQ_API_KEY` | [console.groq.com](https://console.groq.com), only for the AI assistant |
| `MQTT_MODE=hivemq` and `DEVICE_SIGNING_KEY` | For Wokwi. Make a key with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `MQTT_ACCEPT_UNSIGNED=true` | Demo only: accepts the simple Wokwi sketch, which does not sign its messages |

`.env` holds secrets. It is ignored by Git: never publish it.

**4. Allow sign-in links.** Supabase → *Authentication* → *URL Configuration*: Site URL `http://localhost:5173`, and add
`http://localhost:5173/**` to *Redirect URLs*.

**5. Start**

```
npm run dev
```

Open <http://localhost:5173>, create an account, a workspace, a building and a room, then add a device.

## Try it without a board

- **Test page**: in the demo workspace, press **Test** at the top of the menu. Choose a device, press the green ▶ in its
  Wokwi simulation, and its readings appear next to it after about a minute. The page lists things to try.
- **Wokwi**: open the simulation linked above and press ▶. Click the DHT22 and raise the temperature, move the door
  switch, or present a card to the reader. To connect it to your own device in the app, see [docs/WOKWI.md](docs/WOKWI.md).
- **Command-line simulator**: `npm run sim -- --config path/to/echo_config.h --scenario overheat`

## Wiring

![Wiring](docs/schematics/wiring.png)

| Part | ESP32 pin | Part | ESP32 pin |
|---|---|---|---|
| DHT22 | GPIO15 | OLED (I²C) | SDA GPIO21, SCL GPIO22 |
| PIR | GPIO27 | MFRC522 (SPI) | SS 5, SCK 18, MOSI 23, MISO 19, RST 4 |
| Door contact | GPIO14 | LEDs | green 25, yellow 26, red 33 (220 Ω each) |
| MQ-2 | GPIO34, through 10 kΩ / 20 kΩ | Buzzer | GPIO32 |

Other boards: [docs/BOARDS.md](docs/BOARDS.md).

## Where things are

```
apps/web          Web app: React, three.js (3D), charts
apps/server       API, MQTT, alert engine, access control, AI
packages/shared   Rules used by both: sensors, topics, alerts, boards
firmware          ESP32 programs, and wokwi-demo: the files of the Wokwi simulation
supabase          Database: tables, access rules, setup.sql
tools             Simulator, live test, build scripts
docs              Architecture, wiring, boards, Wokwi
```

More: [architecture and security](docs/ARCHITECTURE.md) · [connecting devices](docs/PROVISIONING.md)

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Starts the API and the web app |
| `npm run build`, then `npm start` | Runs the finished version on <http://localhost:8787> |
| `npm test` | All tests |
| `npm run typecheck` | Checks the types |
| `node --env-file=.env --import tsx tools/e2e-live.ts` | Tests the running app with your real database (makes two test users and removes them) |
| `node --env-file=.env --import tsx tools/demo/setup.mts` | Makes the demo workspace: 3 rooms, 5 devices and their simulations. The sign-in details go to `teacher-account.txt`, which Git ignores |
| `python tools/gen-schematics.py` | Draws the schematics again |

## Put it online (Netlify)

You need Node.js 24 and a free [Netlify](https://www.netlify.com) account. [`netlify.toml`](netlify.toml) holds the build settings.

1. Install the tool and sign in: `npm i -g netlify-cli`, then `netlify login`.
2. Create the site: `netlify sites:create --filter @echo/server`.
3. Put the settings of your `.env` in a second file, `.env.netlify`, without `API_HOST`, `API_PORT`, `WEB_ORIGIN` and
   `ARDUINO_CLI`. Git ignores it. Load it with `netlify env:import .env.netlify --filter @echo/server`.
4. Publish: `netlify deploy --prod --filter @echo/server`.
5. Add the new address to Supabase → *Authentication* → *URL Configuration* → *Redirect URLs*.

New sites can start private. To let others in, change the site's visibility in Netlify.

**What is different online.** The free server sleeps when nobody uses it, so the online version listens to the devices only
**while someone has the app open**. Readings and phone alerts stop when nobody does. If the app also runs on a computer with
the same database, only one of the two records at a time. Compiling programs for USB upload needs the Arduino tools, so
it works on a computer only; online you get a ready Arduino project to download instead.

## Extra setup

<details><summary>Writing programs to boards over USB</summary>

The server compiles the firmware and the browser (Chrome or Edge on a computer) writes it to the board. The server needs the
Arduino IDE (or `ARDUINO_CLI` in `.env`), board support `esp32:esp32` (and `esp8266:esp8266` for ESP8266), and the libraries
PubSubClient, DHT sensor library, Adafruit Unified Sensor, MFRC522, OneWire and DallasTemperature in `.arduino/libraries`.
The first compile for a board takes several minutes.
</details>

<details><summary>Critical alerts on your phone</summary>

1. Create keys with `npx web-push generate-vapid-keys` and put them in `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`.
2. Open the app on the phone over **https**. iPhone (iOS 16.4+): *Share → Add to Home Screen* first, then open it from there.
3. *Settings → Phone alerts → Turn on phone alerts*, then *Send test alert*.

Do not expose the development server (port 5173) to the internet: it hands out project files. Use the built version.
</details>

<details><summary>Real use instead of a demo</summary>

The public broker `broker.hivemq.com` can be read by anyone. For real rooms use a private broker, or the built-in one
(`MQTT_MODE=embedded`) with TLS (`MQTT_TLS_CERT_FILE`, `MQTT_TLS_KEY_FILE`, `MQTT_ALLOW_PLAINTEXT=false`), turn
`MQTT_ACCEPT_UNSIGNED` off, and put the API behind https with `TRUST_PROXY=true`.
</details>

---

© 2026 Ahmed Zouaghi, Mira Brahmi
