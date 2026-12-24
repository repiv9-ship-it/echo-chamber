/*
  ECHO // CHAMBER - IoT node firmware (Wokwi simulation)
  ESP32 + DHT22 + PIR + reed switch (slide switch) + SSD1306 OLED + 3 LEDs + buzzer

  Pin map
    DHT22 data   GPIO15        OLED SDA  GPIO21
    PIR out      GPIO27        OLED SCL  GPIO22
    Door (reed)  GPIO14 (INPUT_PULLUP, LOW = closed)
    LED green    GPIO25        LED yellow GPIO26     LED red GPIO33
    Buzzer       GPIO32
    MQ-2 (OPTIONAL, ENABLE_MQ2 = 1)   AOUT -> GPIO34 via divider (ADC1, input only)

  Behaviour (matches the slides)
    - Read DHT22 every 2 s (its minimum sampling interval)
    - Validate (NaN / range), flag a sensor fault after repeated bad reads
    - Filter: a new alert level must persist for CONFIRM_SAMPLES readings
    - Thresholds are configuration (struct Thresholds) with hysteresis
    - Local alerts (OLED, LEDs, buzzer) are updated BEFORE anything is published
    - Telemetry + events go over MQTT; events are buffered if the link drops
    - Wi-Fi / MQTT reconnect with back-off; local monitoring never waits for the network
*/

#include <Arduino.h>
#include <WiFi.h>
#include <PubSubClient.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <DHT.h>
#include <time.h>

// ---------------------------------------------------------------- configuration
#define DEVICE_ID "serverroom01"

// Optional experimental extension (slide 9): MQ-2 smoke / flammable-gas sensor.
// 0 = baseline node, no MQ sensor.  1 = enable the MQ-2 on GPIO34.
// NOT certified fire detection. Uncalibrated: values are % of ADC full scale, not ppm.
#define ENABLE_MQ2 0

// Badge reader (NFC / RFID) at the room entrance: each scan is sent as a "badge_scan" event with the card UID and
// the platform logs who entered or left (scan when entering, scan again when leaving).
// 1 = MFRC522 RFID reader on SPI: SDA/SS=GPIO5, RST=GPIO4, SCK=18, MISO=19, MOSI=23, 3.3V, GND
//     (wired in diagram.json; needs "MFRC522" in libraries.txt). In Wokwi, click the reader to present a tag.
// 0 = no reader. With either setting you can also type   scan 04A1B2C3   in the Serial Monitor to simulate a card.
#define ENABLE_RC522 1
#if ENABLE_RC522
#include <SPI.h>
#include <MFRC522.h>
#endif

const char* WIFI_SSID = "Wokwi-GUEST";   // Wokwi's built-in open Wi-Fi
const char* WIFI_PASS = "";
const char* MQTT_HOST = "broker.hivemq.com";
const uint16_t MQTT_PORT = 1883;

constexpr uint8_t PIN_DHT    = 15;
constexpr uint8_t PIN_PIR    = 27;
constexpr uint8_t PIN_DOOR   = 14;
constexpr uint8_t PIN_LED_G  = 25;
constexpr uint8_t PIN_LED_Y  = 26;
constexpr uint8_t PIN_LED_R  = 33;
constexpr uint8_t PIN_BUZZER = 32;
constexpr uint8_t PIN_MQ2    = 34;   // ADC1, input only (used only if ENABLE_MQ2)

constexpr uint32_t SAMPLE_MS        = 2000;   // DHT22 minimum interval
constexpr uint32_t TELEMETRY_MS     = 10000;
constexpr uint32_t DISPLAY_MS       = 500;
constexpr uint32_t DOOR_DEBOUNCE_MS = 50;
constexpr uint32_t PIR_HOLDOFF_MS   = 3000;
constexpr uint8_t  CONFIRM_SAMPLES  = 3;      // persistence filter
constexpr uint8_t  BAD_READS_FAULT  = 5;
constexpr uint32_t MQ2_WARMUP_MS    = 30000;  // shortened for the simulation; a real MQ-2
                                              // needs a long burn-in and several minutes of preheat

// Placeholder thresholds: tune during testing (slide 11 says they are configuration)
struct Thresholds {
  float tWarn = 28.0f, tCrit = 32.0f, tHyst = 1.0f;
  float hLowWarn = 30.0f, hLowCrit = 20.0f;
  float hHighWarn = 60.0f, hHighCrit = 70.0f, hHyst = 3.0f;
  uint32_t doorOpenWarnMs = 30000;          // door left open too long -> warning
  float gasWarn = 40.0f, gasCrit = 60.0f, gasHyst = 5.0f;   // MQ-2, % of ADC range (placeholders)
} TH;

// ---------------------------------------------------------------- objects
DHT dht(PIN_DHT, DHT22);
Adafruit_SSD1306 oled(128, 64, &Wire, -1);
WiFiClient wifiClient;
PubSubClient mqtt(wifiClient);

char topicTelemetry[48], topicEvents[48], topicStatus[48], clientId[24];

// ---------------------------------------------------------------- state
enum Level : uint8_t { LVL_NORMAL = 0, LVL_WARNING = 1, LVL_CRITICAL = 2 };
const char* LEVEL_NAME[] = {"normal", "warning", "critical"};
const char* LEVEL_OLED[] = {"NORMAL", "WARNING", "CRITICAL"};

float temp = NAN, hum = NAN;
bool haveReading = false, sensorFault = false;
uint8_t badReads = 0;

uint8_t tempLvl = 0, humHiLvl = 0, humLoLvl = 0;   // per-metric levels (hysteresis memory)
uint8_t alertLevel = LVL_NORMAL, pendingLevel = LVL_NORMAL, pendingCount = 0;

bool doorOpen = false, doorRaw = false;
uint32_t doorChangedAt = 0, doorOpenSince = 0;
bool motionNow = false, motionPrev = false;
uint32_t lastMotionEvent = 0;

uint32_t bootId = 0, eventSeq = 0;
uint32_t lastSample = 0, lastTelemetry = 0, lastDisplay = 0;
bool buzzerOn = false;

// MQ-2 (only used when ENABLE_MQ2 = 1)
float gasPct = NAN;
bool mq2Ready = false;
uint8_t gasLvl = 0, gasCand = 0, gasCandCount = 0;

// network back-off
uint32_t wifiBackoff = 5000, nextWifiTry = 15000;
uint32_t mqttBackoff = 2000, nextMqttTry = 0;
bool ntpStarted = false;

// ---------------------------------------------------------------- event buffer
struct QMsg { char topic[48]; char payload[288]; bool retain; };
constexpr uint8_t QSIZE = 24;               // finite buffer (slide 13)
QMsg queueBuf[QSIZE];
uint8_t qHead = 0, qCount = 0;
uint32_t droppedEvents = 0;

void enqueue(const char* topic, const char* payload, bool retain = false) {
  if (qCount == QSIZE) {                    // buffer full: drop the oldest, and count it
    qHead = (qHead + 1) % QSIZE;
    qCount--;
    droppedEvents++;
  }
  QMsg& m = queueBuf[(qHead + qCount) % QSIZE];
  strlcpy(m.topic, topic, sizeof m.topic);
  strlcpy(m.payload, payload, sizeof m.payload);
  m.retain = retain;
  qCount++;
}

void flushQueue() {                          // publish in order, a few at a time
  uint8_t sent = 0;
  while (qCount > 0 && mqtt.connected() && sent < 5) {
    QMsg& m = queueBuf[qHead];
    if (!mqtt.publish(m.topic, m.payload, m.retain)) break;
    qHead = (qHead + 1) % QSIZE;
    qCount--;
    sent++;
  }
}

// ---------------------------------------------------------------- helpers
void nowIso(char* buf, size_t n) {
  time_t t = time(nullptr);
  if (t > 1700000000) {                      // NTP synced
    struct tm tmv;
    gmtime_r(&t, &tmv);
    strftime(buf, n, "%Y-%m-%dT%H:%M:%SZ", &tmv);
  } else {                                   // not synced yet: uptime stamp
    snprintf(buf, n, "uptime+%lums", (unsigned long)millis());
  }
}

void emitEvent(const char* type, const char* severity, const char* detail = "") {
  char ts[32], tb[16], hb[16], json[288];
  nowIso(ts, sizeof ts);
  if (haveReading) {
    snprintf(tb, sizeof tb, "%.1f", temp);
    snprintf(hb, sizeof hb, "%.1f", hum);
  } else {
    strcpy(tb, "null");
    strcpy(hb, "null");
  }
  snprintf(json, sizeof json,
           "{\"id\":\"%08lx-%lu\",\"ts\":\"%s\",\"device\":\"%s\",\"type\":\"%s\","
           "\"severity\":\"%s\",\"temp\":%s,\"hum\":%s,\"door\":\"%s\",\"motion\":%s,"
           "\"detail\":\"%s\"}",
           (unsigned long)bootId, (unsigned long)(++eventSeq), ts, DEVICE_ID, type, severity,
           tb, hb, doorOpen ? "open" : "closed", motionNow ? "true" : "false", detail);
  Serial.printf("[EVENT] %s\n", json);
  enqueue(topicEvents, json);
}

// level with hysteresis, for "too high" and "too low" quantities
uint8_t highLevel(float v, float warn, float crit, float h, uint8_t prev) {
  if (v >= crit) return 2;
  if (prev == 2 && v >= crit - h) return 2;
  if (v >= warn) return 1;
  if (prev >= 1 && v >= warn - h) return 1;
  return 0;
}
uint8_t lowLevel(float v, float warn, float crit, float h, uint8_t prev) {
  if (v <= crit) return 2;
  if (prev == 2 && v <= crit + h) return 2;
  if (v <= warn) return 1;
  if (prev >= 1 && v <= warn + h) return 1;
  return 0;
}

// ---------------------------------------------------------------- badge reader
#if ENABLE_RC522
MFRC522 rfid(5, 4);
#endif
char serialLine[40];
uint8_t serialLen = 0;
char lastBadgeUid[24] = "";
uint32_t lastBadgeAt = 0;

void reportBadge(const char* uid) {
  uint32_t now = millis();
  if (strcmp(uid, lastBadgeUid) == 0 && now - lastBadgeAt < 3000) return;   // same card still on the reader
  strncpy(lastBadgeUid, uid, sizeof lastBadgeUid - 1);
  lastBadgeAt = now;
  Serial.printf("[BADGE] %s\n", uid);
  emitEvent("badge_scan", "info", uid);
}

void badgeTick() {
  while (Serial.available()) {                // simulated reader: "scan <UID>" lines on the serial port
    char c = (char)Serial.read();
    if (c == '\r' || c == '\n') {
      serialLine[serialLen] = 0;
      if (serialLen > 5 && strncasecmp(serialLine, "scan ", 5) == 0) {
        char uid[24];
        uint8_t n = 0;
        for (const char* p = serialLine + 5; *p && n < sizeof uid - 1; p++)
          if (isxdigit((unsigned char)*p)) uid[n++] = (char)toupper((unsigned char)*p);
        uid[n] = 0;
        if (n >= 4) reportBadge(uid);
        else Serial.println("[BADGE] usage: scan 04A1B2C3");
      }
      serialLen = 0;
    } else if (serialLen < sizeof serialLine - 1) {
      serialLine[serialLen++] = c;
    }
  }
#if ENABLE_RC522
  static uint32_t lastPoll = 0;               // poll the reader ~7 times a second: SPI polling on every loop pass
  if (millis() - lastPoll < 150) return;      // wastes CPU (and slows the Wokwi simulation to a crawl)
  lastPoll = millis();
  if (rfid.PICC_IsNewCardPresent() && rfid.PICC_ReadCardSerial()) {
    char uid[24];
    int n = 0;
    for (byte i = 0; i < rfid.uid.size && n < (int)sizeof uid - 2; i++) n += snprintf(uid + n, sizeof uid - n, "%02X", rfid.uid.uidByte[i]);
    reportBadge(uid);
    rfid.PICC_HaltA();
  }
#endif
}

// ---------------------------------------------------------------- sensing
void doorTick() {                            // debounced reed-switch state
  bool raw = (digitalRead(PIN_DOOR) == HIGH);    // HIGH = contact open = door open
  uint32_t now = millis();
  if (raw != doorRaw) { doorRaw = raw; doorChangedAt = now; }
  if (raw != doorOpen && now - doorChangedAt >= DOOR_DEBOUNCE_MS) {
    doorOpen = raw;
    if (doorOpen) doorOpenSince = now;
    emitEvent(doorOpen ? "door_opened" : "door_closed", "info");
  }
}

void pirTick() {
  motionNow = (digitalRead(PIN_PIR) == HIGH);
  uint32_t now = millis();
  if (motionNow && !motionPrev && now - lastMotionEvent >= PIR_HOLDOFF_MS) {
    lastMotionEvent = now;
    emitEvent("motion_detected", "info", "activity only, no identity");
  }
  motionPrev = motionNow;
}

void readClimate() {
  float t = dht.readTemperature();
  float h = dht.readHumidity();
  bool valid = !isnan(t) && !isnan(h) && t >= -40 && t <= 80 && h >= 0 && h <= 100;
  if (!valid) {                              // never turned into a reading or an alert
    if (++badReads >= BAD_READS_FAULT && !sensorFault) {
      sensorFault = true;
      emitEvent("sensor_fault", "warning", "DHT22 invalid reads");
    }
    return;
  }
  badReads = 0;
  if (sensorFault) { sensorFault = false; emitEvent("sensor_recovered", "info"); }
  temp = t; hum = h; haveReading = true;
}

#if ENABLE_MQ2
void readGas() {                             // experimental extension, see slide 9
  if (millis() < MQ2_WARMUP_MS) { mq2Ready = false; return; }   // heater warm-up
  uint32_t sum = 0;
  for (uint8_t i = 0; i < 8; i++) sum += analogRead(PIN_MQ2);   // average out noise
  gasPct = (sum / 8.0f) * 100.0f / 4095.0f;
  if (!mq2Ready) {
    mq2Ready = true;
    emitEvent("gas_sensor_ready", "info", "MQ-2 warm-up done, experimental, uncalibrated");
  }
  uint8_t lvl = highLevel(gasPct, TH.gasWarn, TH.gasCrit, TH.gasHyst, gasLvl);
  if (lvl == gasCand) { if (gasCandCount < 255) gasCandCount++; }
  else { gasCand = lvl; gasCandCount = 1; }
  if (gasCand != gasLvl && gasCandCount >= CONFIRM_SAMPLES) {   // persistence filter
    gasLvl = gasCand;
    char detail[64];
    snprintf(detail, sizeof detail, "gas=%.0f%% of range, not a certified detector", gasPct);
    emitEvent("gas_alert", LEVEL_NAME[gasLvl], detail);
  }
}
#endif

void evaluate() {
  if (!haveReading) return;
  tempLvl  = highLevel(temp, TH.tWarn, TH.tCrit, TH.tHyst, tempLvl);
  humHiLvl = highLevel(hum, TH.hHighWarn, TH.hHighCrit, TH.hHyst, humHiLvl);
  humLoLvl = lowLevel(hum, TH.hLowWarn, TH.hLowCrit, TH.hHyst, humLoLvl);
  uint8_t doorLvl = (doorOpen && millis() - doorOpenSince >= TH.doorOpenWarnMs) ? 1 : 0;

  uint8_t cand = max(max(tempLvl, humHiLvl), max(humLoLvl, doorLvl));
#if ENABLE_MQ2
  if (mq2Ready) cand = max(cand, gasLvl);
#endif

  // persistence filter: the new level must repeat CONFIRM_SAMPLES times
  if (cand == pendingLevel) { if (pendingCount < 255) pendingCount++; }
  else { pendingLevel = cand; pendingCount = 1; }

  if (pendingLevel != alertLevel && pendingCount >= CONFIRM_SAMPLES) {
    alertLevel = pendingLevel;
    char detail[48];
    snprintf(detail, sizeof detail, "T=%.1f H=%.1f door=%s", temp, hum, doorOpen ? "open" : "closed");
    emitEvent("alert_level", LEVEL_NAME[alertLevel], detail);
  }
}

// ---------------------------------------------------------------- local outputs
void updateLeds() {
  digitalWrite(PIN_LED_G, alertLevel == LVL_NORMAL);
  digitalWrite(PIN_LED_Y, alertLevel == LVL_WARNING);
  digitalWrite(PIN_LED_R, alertLevel == LVL_CRITICAL);
}

void buzzerTick() {                          // non-blocking: beep only when CRITICAL
  bool want = (alertLevel == LVL_CRITICAL) && ((millis() / 500) % 2 == 0);
  if (want != buzzerOn) {
    buzzerOn = want;
    if (want) tone(PIN_BUZZER, 2000); else noTone(PIN_BUZZER);
  }
}

void drawDisplay() {
  oled.clearDisplay();
  oled.setTextSize(1);
  oled.setTextColor(SSD1306_WHITE);
  oled.setCursor(0, 0);  oled.println("ECHO//CHAMBER");
#if ENABLE_MQ2
  oled.setCursor(84, 0);
  if (mq2Ready) oled.printf("GAS:%d%%", (int)min(gasPct, 99.0f));
  else          oled.print("GAS:WARM");
#endif
  oled.setCursor(0, 11);
  if (haveReading) oled.printf("T:%.1fC  H:%.1f%%", temp, hum);
  else             oled.print("T:--  H:--");
  oled.setCursor(0, 22); oled.printf("DOOR:   %s", doorOpen ? "OPEN" : "CLOSED");
  oled.setCursor(0, 33); oled.printf("MOTION: %s", motionNow ? "DETECTED" : "NONE");
  oled.setCursor(0, 44); oled.printf("STATUS: %s%s", LEVEL_OLED[alertLevel], sensorFault ? " !S" : "");
  oled.setCursor(0, 55);
  oled.printf("WIFI:%s MQTT:%s Q:%u",
              WiFi.status() == WL_CONNECTED ? "OK" : "--",
              mqtt.connected() ? "OK" : "--", qCount);
  oled.display();
}

// ---------------------------------------------------------------- network
void netTick() {
  uint32_t now = millis();
  if (WiFi.status() != WL_CONNECTED) {       // back-off reconnect, never blocks
    if (now >= nextWifiTry) {
      WiFi.reconnect();
      wifiBackoff = (wifiBackoff * 2 > 60000) ? 60000 : wifiBackoff * 2;
      nextWifiTry = now + wifiBackoff;
    }
    return;
  }
  wifiBackoff = 5000;
  if (!ntpStarted) { configTime(0, 0, "pool.ntp.org", "time.google.com"); ntpStarted = true; }

  if (!mqtt.connected()) {
    if (now >= nextMqttTry) {
      if (mqtt.connect(clientId, nullptr, nullptr, topicStatus, 1, true, "{\"state\":\"offline\"}")) {
        mqtt.publish(topicStatus, "{\"state\":\"online\"}", true);
        mqttBackoff = 2000;
        Serial.println("[MQTT] connected");
      } else {
        mqttBackoff = (mqttBackoff * 2 > 60000) ? 60000 : mqttBackoff * 2;
        nextMqttTry = now + mqttBackoff;
        Serial.printf("[MQTT] failed, retry in %lus\n", (unsigned long)(mqttBackoff / 1000));
      }
    }
    return;
  }
  mqtt.loop();
  flushQueue();
}

void publishTelemetry() {
  if (!haveReading || !mqtt.connected()) return;   // telemetry is not buffered, events are
  char ts[32], json[240], gb[24] = "";
  nowIso(ts, sizeof ts);
#if ENABLE_MQ2
  if (mq2Ready) snprintf(gb, sizeof gb, ",\"gas\":%.0f", gasPct);
#endif
  snprintf(json, sizeof json,
           "{\"ts\":\"%s\",\"device\":\"%s\",\"temp\":%.1f,\"hum\":%.1f,\"door\":\"%s\","
           "\"motion\":%s,\"level\":\"%s\",\"queued\":%u,\"dropped\":%lu%s}",
           ts, DEVICE_ID, temp, hum, doorOpen ? "open" : "closed", motionNow ? "true" : "false",
           LEVEL_NAME[alertLevel], qCount, (unsigned long)droppedEvents, gb);
  mqtt.publish(topicTelemetry, json);
  Serial.printf("[TELEMETRY] %s\n", json);
}

// ---------------------------------------------------------------- setup / loop
void setup() {
  Serial.begin(115200);
  pinMode(PIN_PIR, INPUT);
  pinMode(PIN_DOOR, INPUT_PULLUP);
  pinMode(PIN_LED_G, OUTPUT);
  pinMode(PIN_LED_Y, OUTPUT);
  pinMode(PIN_LED_R, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT);
#if ENABLE_MQ2
  pinMode(PIN_MQ2, INPUT);
  analogSetPinAttenuation(PIN_MQ2, ADC_11db);   // full 0 to ~3.3 V range
#endif

  dht.begin();
  Wire.begin(21, 22);
  if (!oled.begin(SSD1306_SWITCHCAPVCC, 0x3C)) Serial.println("[OLED] not found");

  doorRaw = doorOpen = (digitalRead(PIN_DOOR) == HIGH);
  if (doorOpen) doorOpenSince = millis();

  bootId = esp_random();
  snprintf(topicTelemetry, sizeof topicTelemetry, "echo/%s/telemetry", DEVICE_ID);
  snprintf(topicEvents, sizeof topicEvents, "echo/%s/events", DEVICE_ID);
  snprintf(topicStatus, sizeof topicStatus, "echo/%s/status", DEVICE_ID);
  snprintf(clientId, sizeof clientId, "echo-%08lx", (unsigned long)bootId);

  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setBufferSize(512);
  mqtt.setSocketTimeout(3);                  // a failed connect never freezes local alerts for long

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS, 6);       // channel 6 = fastest in Wokwi

#if ENABLE_RC522
  SPI.begin();
  rfid.PCD_Init();
  {
    byte v = rfid.PCD_ReadRegister(MFRC522::VersionReg);   // 0x00 / 0xFF = no reader answering on SPI
    if (v == 0x00 || v == 0xFF) Serial.println("[BADGE] MFRC522 not found (check wiring). Serial scan still works.");
    else Serial.printf("[BADGE] MFRC522 reader ready (v0x%02X). Present a tag, or type: scan 04A1B2C3\n", v);
  }
#else
  Serial.println("[BADGE] reader ready. Simulate a card: scan 04A1B2C3");
#endif

  emitEvent("boot", "info", "node started");
  updateLeds();
  drawDisplay();
}

void loop() {
  uint32_t now = millis();

  doorTick();
  pirTick();
  badgeTick();

  if (now - lastSample >= SAMPLE_MS) {
    lastSample = now;
    readClimate();
#if ENABLE_MQ2
    readGas();
#endif
    evaluate();
    updateLeds();                            // local alerts first...
    drawDisplay();
  }

  buzzerTick();
  netTick();                                 // ...network afterwards

  if (now - lastTelemetry >= TELEMETRY_MS) {
    lastTelemetry = now;
    publishTelemetry();
  }
  if (now - lastDisplay >= DISPLAY_MS) {
    lastDisplay = now;
    drawDisplay();
  }
}
