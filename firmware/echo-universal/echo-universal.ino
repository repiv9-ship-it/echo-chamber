/*
  ECHO // CHAMBER - firmware for the device setup assistant
  Boards: ESP32, ESP32-S3, ESP32-C3, ESP8266 (NodeMCU, D1 mini)

  echo_build.h   which part is on which pin (generated; no secrets)
  echo_config.h  Wi-Fi, broker and device key. OPTIONAL: the assistant writes these settings to their own place in the
                 flash, so the program itself contains no secrets. With the Arduino IDE, put echo_config.h next to this file.

  Messages follow the platform contract v2: <base>/<metric>, /status, /events; the platform sends /config (new topic base
  after a rename) and /cmd (switch an output). On a shared broker every message in both directions is signed (HMAC-SHA256)
  and carries the time.
*/
#include <Arduino.h>
#include "echo_build.h"
#if __has_include("echo_config.h")
#include "echo_config.h"
#define ECHO_COMPILED_CONFIG 1
#else
#define ECHO_COMPILED_CONFIG 0
#endif

#if defined(ESP8266)
#include <ESP8266WiFi.h>
#include <WiFiClientSecure.h>
#include <EEPROM.h>
#include <bearssl/bearssl_hmac.h>
#define ADC_MAX 1023.0f
#else
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <Preferences.h>
#include <esp_partition.h>
#include <esp_sntp.h>
#include <mbedtls/md.h>
#define ADC_MAX 4095.0f
#endif
#include <PubSubClient.h>
#include <time.h>

#if ECHO_HAS_DHT22
#include <DHT.h>
DHT dht(ECHO_DHT22_DATA, DHT22);
#endif
#if ECHO_HAS_DS18B20
#include <OneWire.h>
#include <DallasTemperature.h>
OneWire oneWire(ECHO_DS18B20_DATA);
DallasTemperature probe(&oneWire);
#endif
#if ECHO_HAS_MPU6050
#include <Wire.h>
#endif
#if ECHO_HAS_RC522
#include <SPI.h>
#include <MFRC522.h>
MFRC522 reader(ECHO_RC522_SS, ECHO_RC522_RST);
#endif

// types used by functions come before the first function (the Arduino build needs that)
struct Contact { bool state = false, raw = false, known = false; uint32_t at = 0; };
struct Health { uint8_t bad = 0; bool fault = false; };
// ---------------------------------------------------------------- settings
struct Settings { const char *id = "", *user = "", *pass = "", *key = "", *host = "", *ca = "", *base = "", *ssid = "", *wifi = ""; uint16_t port = 0; bool tls = false; } S;
bool haveSettings = false;

uint32_t crc32of(const uint8_t* p, size_t n) {
  uint32_t c = 0xFFFFFFFF;
  while (n--) { c ^= *p++; for (uint8_t k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >> 1) : c >> 1; }
  return ~c;
}
bool loadSettings() {
#if ECHO_COMPILED_CONFIG
  S.id = ECHO_DEVICE_UUID; S.user = ECHO_MQTT_USERNAME; S.host = ECHO_MQTT_HOST; S.port = ECHO_MQTT_PORT; S.tls = ECHO_MQTT_TLS;
  S.base = ECHO_TOPIC_BASE; S.ssid = ECHO_WIFI_SSID; S.wifi = ECHO_WIFI_PASS;
#if defined(ECHO_SIGN_KEY)
  S.key = ECHO_SIGN_KEY;
#else
  S.pass = ECHO_MQTT_PASSWORD;
#endif
#if defined(ECHO_MQTT_CA_CERT)
  S.ca = ECHO_MQTT_CA_CERT;
#endif
  return true;
#else
  constexpr size_t SIZE = 4096;
  char* buf = (char*)malloc(SIZE);           // kept: the settings point into it
  if (!buf) return false;
#if defined(ESP8266)
  bool ok = ESP.flashRead(0x200000, (uint32_t*)buf, SIZE);
#else
  const esp_partition_t* part = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_DATA_SPIFFS, NULL);
  bool ok = part && esp_partition_read(part, 0, buf, SIZE) == ESP_OK;
#endif
  uint32_t len = 0, crc = 0;
  if (ok) { memcpy(&len, buf + 8, 4); memcpy(&crc, buf + 12, 4); }
  if (!ok || memcmp(buf, "ECHOCFG1", 8) != 0 || len == 0 || len > SIZE - 16 || crc32of((uint8_t*)buf + 16, len) != crc) { free(buf); return false; }
  buf[16 + len - 1] = 0;
  for (char* p = buf + 16; *p && p < buf + 16 + len;) {
    const char* k = p; p += strlen(p) + 1;
    const char* v = p; p += strlen(p) + 1;
    if (!strcmp(k, "id")) S.id = v; else if (!strcmp(k, "user")) S.user = v; else if (!strcmp(k, "pass")) S.pass = v;
    else if (!strcmp(k, "key")) S.key = v; else if (!strcmp(k, "host")) S.host = v; else if (!strcmp(k, "ca")) S.ca = v;
    else if (!strcmp(k, "base")) S.base = v; else if (!strcmp(k, "ssid")) S.ssid = v; else if (!strcmp(k, "wifi")) S.wifi = v;
    else if (!strcmp(k, "port")) S.port = atoi(v); else if (!strcmp(k, "tls")) S.tls = v[0] == '1';
  }
  return S.id[0] && S.host[0] && S.base[0] && S.port;
#endif
}

// ---------------------------------------------------------------- network objects and topics
WiFiClient plainClient;
WiFiClientSecure tlsClient;
PubSubClient mqtt(plainClient);
constexpr size_t BASE_MAX = 160;
char topicBase[BASE_MAX] = "", pendingBase[BASE_MAX] = "";
uint32_t bootId = 0, eventSeq = 0;
bool signedMode() { return S.key[0] != 0; }
bool clockSynced() { return time(nullptr) > 1700000000; }

bool validBase(const char* b) {
  size_t n = strlen(b);
  if (n < 12 || n >= BASE_MAX || strncmp(b, "echo/", 5) != 0) return false;
  uint8_t slashes = 0;
  for (size_t i = 0; i < n; i++) {
    char c = b[i];
    if (c == '/') { slashes++; if (b[i + 1] == '/' || !b[i + 1]) return false; }
    else if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-')) return false;
  }
  return slashes == 3;
}
// A topic base received later is remembered, but only for this device and these settings: newer settings always win.
uint32_t settingsMark() { uint32_t a = crc32of((const uint8_t*)S.id, strlen(S.id)); return a ^ crc32of((const uint8_t*)S.base, strlen(S.base)); }
void loadBase() {
  strlcpy(topicBase, S.base, sizeof topicBase);
  char stored[BASE_MAX] = ""; uint32_t mark = 0;
#if defined(ESP8266)
  EEPROM.begin(256); EEPROM.get(0, mark); for (size_t i = 0; i < BASE_MAX; i++) stored[i] = EEPROM.read(4 + i);
  EEPROM.end();
#else
  Preferences p; p.begin("echo-u", true); mark = p.getUInt("mark", 0); p.getString("base", stored, sizeof stored); p.end();
#endif
  stored[BASE_MAX - 1] = 0;
  if (mark == settingsMark() && validBase(stored)) strlcpy(topicBase, stored, sizeof topicBase);
}
void saveBase(const char* b) {
#if defined(ESP8266)
  EEPROM.begin(256); EEPROM.put(0, settingsMark()); for (size_t i = 0; i < BASE_MAX; i++) EEPROM.write(4 + i, i < strlen(b) ? b[i] : 0);
  EEPROM.end();
#else
  Preferences p; p.begin("echo-u", false); p.putUInt("mark", settingsMark()); p.putString("base", b); p.end();
#endif
}

// ---------------------------------------------------------------- signing
bool hmacHex(const char* topic, const char* body, char* out65) {
  if (strlen(S.key) != 64) return false;
  uint8_t key[32], mac[32];
  for (int i = 0; i < 32; i++) {
    char h[3] = {S.key[2 * i], S.key[2 * i + 1], 0}, *end;
    key[i] = strtoul(h, &end, 16);
    if (*end) return false;
  }
#if defined(ESP8266)
  br_hmac_key_context kc; br_hmac_context ctx;
  br_hmac_key_init(&kc, &br_sha256_vtable, key, sizeof key);
  br_hmac_init(&ctx, &kc, 0);
  br_hmac_update(&ctx, topic, strlen(topic)); br_hmac_update(&ctx, "\n", 1); br_hmac_update(&ctx, body, strlen(body));
  br_hmac_out(&ctx, mac);
#else
  mbedtls_md_context_t ctx; mbedtls_md_init(&ctx);
  bool ok = mbedtls_md_setup(&ctx, mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), 1) == 0 && mbedtls_md_hmac_starts(&ctx, key, sizeof key) == 0
    && mbedtls_md_hmac_update(&ctx, (const uint8_t*)topic, strlen(topic)) == 0 && mbedtls_md_hmac_update(&ctx, (const uint8_t*)"\n", 1) == 0
    && mbedtls_md_hmac_update(&ctx, (const uint8_t*)body, strlen(body)) == 0 && mbedtls_md_hmac_finish(&ctx, mac) == 0;
  mbedtls_md_free(&ctx);
  if (!ok) return false;
#endif
  for (int i = 0; i < 32; i++) sprintf(out65 + 2 * i, "%02x", mac[i]);
  return true;
}
void fullTopic(const char* channel, char* out, size_t n) { snprintf(out, n, "%s/%s", topicBase, channel); }

/** json must be an object. */
bool publishTo(const char* channel, const char* json, bool retain = false) {
  if (!mqtt.connected()) return false;
  char t[BASE_MAX + 24]; fullTopic(channel, t, sizeof t);
  if (!signedMode()) return mqtt.publish(t, json, retain);
  if (!clockSynced()) return false;
  static char body[480], out[580]; char sig[65];
  snprintf(body, sizeof body, "{\"t\":%lu%s%s", (unsigned long)time(nullptr), json[1] == '}' ? "" : ",", json + 1);
  size_t n = strlen(body);
  if (body[n - 1] != '}' || !hmacHex(t, body, sig)) return false;
  snprintf(out, sizeof out, "%.*s,\"sig\":\"%s\"}", (int)(n - 1), body, sig);
  return mqtt.publish(t, out, false);
}

// ---------------------------------------------------------------- events (kept while the network is away)
struct Event { char json[256]; };
constexpr uint8_t QSIZE = 12;
Event queueBuf[QSIZE]; uint8_t qHead = 0, qCount = 0;
/** extra: more JSON fields, starting with a comma, or "" */
void emitEvent(const char* type, const char* severity, const char* detail, const char* extra = "") {
  if (qCount == QSIZE) { qHead = (qHead + 1) % QSIZE; qCount--; }
  Event& e = queueBuf[(qHead + qCount++) % QSIZE];
  snprintf(e.json, sizeof e.json, "{\"id\":\"%08lx-%lu\",\"type\":\"%s\",\"severity\":\"%s\",\"detail\":\"%s\"%s}", (unsigned long)bootId, (unsigned long)++eventSeq, type, severity, detail, extra);
  Serial.printf("[EVENT] %s\n", e.json);
}
void flushEvents() { for (uint8_t i = 0; i < 4 && qCount; i++) { if (!publishTo("events", queueBuf[qHead].json)) return; qHead = (qHead + 1) % QSIZE; qCount--; } }
void publishNumber(const char* metric, float v, uint8_t decimals) { char j[48]; snprintf(j, sizeof j, "{\"v\":%.*f}", decimals, v); if (publishTo(metric, j)) Serial.printf("[DATA] %s=%.*f\n", metric, decimals, v); }
void publishBool(const char* metric, bool v) { if (publishTo(metric, v ? "{\"v\":true}" : "{\"v\":false}")) Serial.printf("[DATA] %s=%d\n", metric, v); }

// ---------------------------------------------------------------- outputs
bool setOutput(const char* name, bool on) {
#if ECHO_HAS_RELAY
  if (!strcmp(name, "relay")) { digitalWrite(ECHO_RELAY_IN, on != (bool)ECHO_RELAY_INVERT); return true; }
#endif
#if ECHO_HAS_LED
  if (!strcmp(name, "led")) { digitalWrite(ECHO_LED_IN, on != (bool)ECHO_LED_INVERT); return true; }
#endif
#if ECHO_HAS_BUZZER
  if (!strcmp(name, "buzzer")) { digitalWrite(ECHO_BUZZER_IN, on != (bool)ECHO_BUZZER_INVERT); return true; }
#endif
  return false;
}

// ---------------------------------------------------------------- messages from the platform
/** Copies the string value of "key" (no escapes: the platform only sends plain names here). */
bool jsonStr(const char* json, const char* key, char* out, size_t n) {
  char k[24]; snprintf(k, sizeof k, "\"%s\":\"", key);
  const char* a = strstr(json, k); if (!a) return false;
  a += strlen(k); const char* b = strchr(a, '"');
  if (!b || (size_t)(b - a) >= n) return false;
  memcpy(out, a, b - a); out[b - a] = 0; return true;
}
char lastCmd[40] = ""; long lastCmdT = 0;
void onMessage(char* topic, byte* payload, unsigned int len) {
  static char buf[513], here[BASE_MAX + 24];
  if (!len || len > 512) return;
  memcpy(buf, payload, len); buf[len] = 0;
  const char* channel = strrchr(topic, '/'); if (!channel) return;
  channel++;
  fullTopic(channel, here, sizeof here);
  if (strcmp(here, topic) != 0) return;
  long t = 0;
  if (signedMode()) {                        // anyone can write on a shared broker: only fresh messages signed by the platform count
    char* s = strstr(buf, ",\"sig\":\"");
    char given[65], expect[65];
    if (!s || strlen(s) != 8 + 64 + 2) { Serial.println("[CMD] ignored: not signed"); return; }
    memcpy(given, s + 8, 64); given[64] = 0; s[0] = '}'; s[1] = 0;
    if (!hmacHex(topic, buf, expect) || strcmp(given, expect) != 0) { Serial.println("[CMD] ignored: bad signature"); return; }
    const char* tk = strstr(buf, "\"t\":"); t = tk ? atol(tk + 4) : 0;
    long now = (long)time(nullptr);
    if (!clockSynced() || t < now - 120 || t > now + 120) { Serial.println("[CMD] ignored: too old"); return; }
  }
  if (!strcmp(channel, "config")) {
    char nb[BASE_MAX];
    if (jsonStr(buf, "topic_base", nb, sizeof nb) && validBase(nb) && strcmp(nb, topicBase) != 0) strlcpy(pendingBase, nb, sizeof pendingBase);
  } else if (!strcmp(channel, "cmd")) {
    char id[40], out[16];
    if (!jsonStr(buf, "id", id, sizeof id) || !jsonStr(buf, "output", out, sizeof out)) return;
    if (!strcmp(id, lastCmd) || t < lastCmdT) return;   // the same or an older command again
    strlcpy(lastCmd, id, sizeof lastCmd); lastCmdT = t;
    bool on = strstr(buf, "\"on\":true") != nullptr, ok = setOutput(out, on);
    Serial.printf("[CMD] %s %s: %s\n", out, on ? "on" : "off", ok ? "done" : "no such output");
    char extra[112]; snprintf(extra, sizeof extra, ",\"command\":\"%s\",\"output\":\"%s\",\"on\":%s", id, out, on ? "true" : "false");
    emitEvent(ok ? "command_done" : "command_failed", ok ? "info" : "warning", ok ? "output switched" : "this device has no such output", extra);
  }
}

// ---------------------------------------------------------------- network
uint32_t nextWifi = 0, wifiWait = 5000, nextMqtt = 0, mqttWait = 2000;
bool wifiUp = false, ntpStarted = false;
void netTick() {
  uint32_t now = millis();
  if (WiFi.status() != WL_CONNECTED) {
    if (wifiUp) { wifiUp = false; Serial.println("[WIFI] lost"); }
    if ((int32_t)(now - nextWifi) >= 0) {
      if (nextWifi) Serial.printf("[WIFI] not connected (status %d). Check the name, the password, and that it is a 2.4 GHz network\n", (int)WiFi.status());
      WiFi.disconnect(); WiFi.begin(S.ssid, S.wifi[0] ? S.wifi : nullptr);
      nextWifi = now + max(wifiWait, (uint32_t)15000);
      wifiWait = min(wifiWait * 2, (uint32_t)60000);
    }
    return;
  }
  if (!wifiUp) { wifiUp = true; wifiWait = 5000; Serial.printf("[WIFI] connected, address %s, signal %d dBm\n", WiFi.localIP().toString().c_str(), (int)WiFi.RSSI()); }
  if (!ntpStarted) {
#if !defined(ESP8266)
    sntp_set_sync_interval(15000);           // simulators run slower than real time; signed messages need the right time
#endif
    configTime(0, 0, "pool.ntp.org", "time.google.com"); ntpStarted = true;
  }
  static bool clockSaid = false;
  if ((signedMode() || S.tls) && !clockSynced()) return;
  if (!clockSaid && clockSynced()) { clockSaid = true; Serial.println("[TIME] synchronised"); }
  if (pendingBase[0]) {
    saveBase(pendingBase);
    if (mqtt.connected()) mqtt.disconnect();
    strlcpy(topicBase, pendingBase, sizeof topicBase); pendingBase[0] = 0; nextMqtt = now;
    emitEvent("topic_updated", "info", "topic base updated from platform");
  }
  if (mqtt.connected()) { mqtt.loop(); flushEvents(); return; }
  if ((int32_t)(now - nextMqtt) < 0) return;
  char st[BASE_MAX + 24]; fullTopic("status", st, sizeof st);
  bool ok = signedMode() ? mqtt.connect(S.user) : mqtt.connect(S.user, S.user, S.pass, st, 1, true, "{\"state\":\"offline\"}");
  if (!ok) {
    int e = mqtt.state(); bool refused = e == 4 || e == 5;
    mqttWait = refused ? 300000 : min(mqttWait * 2, (uint32_t)60000); nextMqtt = millis() + mqttWait;
    Serial.printf("[MQTT] failed (%d)%s, next try in %lu s\n", e, refused ? ": key refused, get a new one on the device page" : "", (unsigned long)(mqttWait / 1000));
    return;
  }
  mqttWait = 2000;
  Serial.printf("[MQTT] connected to %s, topics %s\n", S.host, topicBase);
  char j[128]; snprintf(j, sizeof j, "{\"state\":\"online\",\"boot\":\"%08lx\",\"fw\":\"echo-universal/1\",\"board\":\"" ECHO_BOARD "\"}", (unsigned long)bootId);
  publishTo("status", j, true);
  fullTopic("config", st, sizeof st); mqtt.subscribe(st, 1);
  fullTopic("cmd", st, sizeof st); mqtt.subscribe(st, 1);
}

// ---------------------------------------------------------------- sensors
/** Debounced input; true when the state changed. */
bool contactTick(Contact& c, bool raw, uint32_t holdMs) {
  uint32_t now = millis();
  if (raw != c.raw) { c.raw = raw; c.at = now; }
  if ((raw != c.state || !c.known) && now - c.at >= holdMs) { bool first = !c.known; c.state = raw; c.known = true; return !first; }
  return false;
}
/** Counts bad readings; a broken sensor is reported once, and once more when it works again. */
void healthTick(Health& h, bool good, const char* name) {
  if (good) { h.bad = 0; if (h.fault) { h.fault = false; emitEvent("sensor_recovered", "info", name); } return; }
  if (h.bad < 255) h.bad++;
  if (h.bad >= 5 && !h.fault) { h.fault = true; emitEvent("sensor_fault", "warning", name); }
}
#if ECHO_HAS_DOOR
Contact door;
#endif
#if ECHO_HAS_PIR
Contact motion;
#endif
#if ECHO_HAS_LEAK
Contact leak;
#endif
#if ECHO_HAS_DHT22
float airT = NAN, airH = NAN; Health dhtHealth;
#endif
#if ECHO_HAS_DS18B20
float probeT = NAN; Health probeHealth;
#endif
#if ECHO_HAS_MPU6050
float shake = NAN; Health mpuHealth; bool mpuAwake = false;
bool mpuRead(float& g) {
  if (!mpuAwake) { Wire.beginTransmission(0x68); Wire.write(0x6B); Wire.write(0); if (Wire.endTransmission() != 0) return false; mpuAwake = true; }
  Wire.beginTransmission(0x68); Wire.write(0x3B);
  if (Wire.endTransmission(false) != 0 || Wire.requestFrom(0x68, 6) != 6) { mpuAwake = false; return false; }
  float sum = 0;
  for (int i = 0; i < 3; i++) { int16_t v = (int16_t)((Wire.read() << 8) | Wire.read()); float a = v / 16384.0f; sum += a * a; }
  g = fabsf(sqrtf(sum) - 1.0f); return true;
}
#endif
#if ECHO_HAS_RC522
char lastUid[24] = ""; uint32_t lastUidAt = 0;
void badgeTick() {
  static uint32_t next = 0;
  if ((int32_t)(millis() - next) < 0) return;
  next = millis() + 100;
  if (!reader.PICC_IsNewCardPresent() || !reader.PICC_ReadCardSerial()) return;
  char uid[24] = "";
  for (byte i = 0; i < reader.uid.size && i < 10; i++) sprintf(uid + 2 * i, "%02X", reader.uid.uidByte[i]);
  reader.PICC_HaltA();
  if (!strcmp(uid, lastUid) && millis() - lastUidAt < 3000) return;    // the same badge still on the reader
  strlcpy(lastUid, uid, sizeof lastUid); lastUidAt = millis();
  char extra[40]; snprintf(extra, sizeof extra, ",\"uid\":\"%s\"", uid);
  emitEvent("badge_scan", "info", "badge read", extra);
}
#endif

void fastTick() {
#if ECHO_HAS_DOOR
  if (contactTick(door, digitalRead(ECHO_DOOR_SW) == HIGH, 50)) { emitEvent(door.state ? "door_opened" : "door_closed", "info", "door contact"); publishBool("door", door.state); }
#endif
#if ECHO_HAS_PIR
  if (contactTick(motion, digitalRead(ECHO_PIR_OUT) == HIGH, 100)) { if (motion.state) emitEvent("motion_detected", "info", "activity only, no identity"); publishBool("motion", motion.state); }
#endif
#if ECHO_HAS_LEAK
  if (contactTick(leak, digitalRead(ECHO_LEAK_DO) == LOW, 500)) { emitEvent(leak.state ? "leak_detected" : "leak_cleared", leak.state ? "warning" : "info", "leak probe"); publishBool("leak", leak.state); }
#endif
#if ECHO_HAS_RC522
  badgeTick();
#endif
#if ECHO_HAS_MPU6050
  static uint32_t next = 0;                  // the strongest shake since the last report
  if ((int32_t)(millis() - next) >= 0) { next = millis() + 50; float g; bool ok = mpuRead(g); healthTick(mpuHealth, ok, "MPU-6050 not answering"); if (ok) shake = isnan(shake) ? g : max(shake, g); else next = millis() + 1000; }
#endif
}
void slowTick() {                            // every 2 s
#if ECHO_HAS_DHT22
  float t = dht.readTemperature(), h = dht.readHumidity();
  bool ok = !isnan(t) && !isnan(h) && t >= -40 && t <= 80 && h >= 0 && h <= 100;
  healthTick(dhtHealth, ok, "DHT22 not answering");
  if (ok) { airT = t; airH = h; } else if (dhtHealth.fault) airT = airH = NAN;
#endif
#if ECHO_HAS_DS18B20
  float p = probe.getTempCByIndex(0); probe.requestTemperatures();
  bool good = p > -55 && p < 125 && p != 85.0f;   // -127: no probe, 85: not measured yet
  healthTick(probeHealth, good, "DS18B20 not answering");
  if (good) probeT = p; else if (probeHealth.fault) probeT = NAN;
#endif
}
void sendAll() {
#if ECHO_HAS_DHT22
  if (!isnan(airT)) { publishNumber("temp", airT, 1); publishNumber("humidity", airH, 1); }
#endif
#if ECHO_HAS_DS18B20
  if (!isnan(probeT)) publishNumber("temp", probeT, 1);
#endif
#if ECHO_HAS_DOOR
  if (door.known) publishBool("door", door.state);
#endif
#if ECHO_HAS_PIR
  if (motion.known) publishBool("motion", motion.state);
#endif
#if ECHO_HAS_LEAK
  if (leak.known) publishBool("leak", leak.state);
#endif
#if ECHO_HAS_MQ2
  if (millis() > 30000) { uint32_t s = 0; for (uint8_t i = 0; i < 8; i++) s += analogRead(ECHO_MQ2_AO); publishNumber("gas", s / 8.0f * 100.0f / ADC_MAX, 1); }
#endif
#if ECHO_HAS_MPU6050
  if (!isnan(shake)) { publishNumber("vibration", shake, 3); shake = NAN; }
#endif
  if (!eventSeq) return;
  static uint32_t last = 0;                  // devices with only outputs or a badge reader: still show as online
  if (millis() - last > 30000) { last = millis(); publishTo("status", "{\"state\":\"online\"}"); }
}

void setup() {
  // outputs first, so nothing switches on by itself while starting
#if ECHO_HAS_RELAY
  digitalWrite(ECHO_RELAY_IN, ECHO_RELAY_INVERT); pinMode(ECHO_RELAY_IN, OUTPUT);
#endif
#if ECHO_HAS_LED
  digitalWrite(ECHO_LED_IN, ECHO_LED_INVERT); pinMode(ECHO_LED_IN, OUTPUT);
#endif
#if ECHO_HAS_BUZZER
  digitalWrite(ECHO_BUZZER_IN, ECHO_BUZZER_INVERT); pinMode(ECHO_BUZZER_IN, OUTPUT);
#endif
  Serial.begin(115200);
  delay(200);
  Serial.printf("\n[BOOT] echo-universal/1 on %s\n", ECHO_BOARD);
#if ECHO_HAS_DHT22
  dht.begin();
#endif
#if ECHO_HAS_DS18B20
  probe.begin(); probe.setWaitForConversion(false); probe.requestTemperatures();
#endif
#if ECHO_HAS_DOOR
  pinMode(ECHO_DOOR_SW, INPUT_PULLUP);
#endif
#if ECHO_HAS_PIR
  pinMode(ECHO_PIR_OUT, INPUT);
#endif
#if ECHO_HAS_LEAK
  pinMode(ECHO_LEAK_DO, INPUT_PULLUP);
#endif
#if ECHO_HAS_MPU6050
  Wire.begin(ECHO_MPU6050_SDA, ECHO_MPU6050_SCL);
#endif
#if ECHO_HAS_RC522
#if defined(ESP8266)
  SPI.begin();
#else
  SPI.begin(ECHO_RC522_SCK, ECHO_RC522_MISO, ECHO_RC522_MOSI, ECHO_RC522_SS);
#endif
  reader.PCD_Init();
  byte v = reader.PCD_ReadRegister(MFRC522::VersionReg);
  Serial.printf("[BADGE] reader %s (0x%02X)\n", v == 0 || v == 0xFF ? "NOT FOUND, check its wires" : "found", v);
#endif
#if defined(ESP8266)
  bootId = ESP.random();
#else
  bootId = esp_random();
#endif
  haveSettings = loadSettings();
  if (!haveSettings) { Serial.println("[SETUP] No settings on this board. Upload it again from the setup assistant, or add echo_config.h."); return; }
  loadBase();
  if (S.tls) {
#if defined(ESP8266)
    static BearSSL::X509List* ca = S.ca[0] ? new BearSSL::X509List(S.ca) : nullptr;
    if (ca) tlsClient.setTrustAnchors(ca);
    tlsClient.setBufferSizes(4096, 512);
#else
    if (S.ca[0]) tlsClient.setCACert(S.ca);
#endif
    if (!S.ca[0]) Serial.println("[MQTT] No certificate for this broker in the settings: the connection will fail");
    mqtt.setClient(tlsClient);
  }
  mqtt.setServer(S.host, S.port); mqtt.setCallback(onMessage); mqtt.setBufferSize(1024); mqtt.setKeepAlive(30); mqtt.setSocketTimeout(5);
  WiFi.mode(WIFI_STA); WiFi.persistent(false);
  Serial.printf("[WIFI] connecting to \"%s\"\n", S.ssid);
  emitEvent("boot", "info", "device started");
}

void loop() {
  static uint32_t slow = 0, sent = 0;
  if (!haveSettings) { delay(5000); Serial.println("[SETUP] No settings on this board."); return; }
  fastTick();
  if (millis() - slow >= 2000) { slow = millis(); slowTick(); }
  netTick();
  if (mqtt.connected() && (!sent || millis() - sent >= ECHO_TELEMETRY_MS)) { sent = millis(); sendAll(); }
  delay(2);
}
