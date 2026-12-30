/*
 * ============================================================================
 *  AERX WATER — ESP32 Atmospheric Water Collection Firmware
 *  Tagline: Beyond Nature Limit
 * ============================================================================
 *  Hardware:
 *    - ESP32 DevKit V1
 *    - DS18B20 Temperature Sensor (+ 4.7K pull-up resistor between DATA & 3.3V)
 *    - DHT11 Sensor (Environmental / Ambient Temperature & Relative Humidity)
 *    - 3-Channel Relay Module:
 *        Relay 1: Compressor
 *        Relay 2: Water Pump
 *        Relay 3: 12V Cooling Fan
 *    - Active Piezo Buzzer
 *
 *  Security Architecture:
 *    - Uses Firebase Auth Email/Password for a dedicated, claim-scoped device
 *      account (custom claim: { "deviceId": "aerx_001", "role": "device" }).
 *    - NO service-account private keys or database secrets stored in firmware.
 *    - Manual compressor PIN is verified on the ESP32 using salted SHA-256:
 *      SHA-256("AERX:" + MANUAL_CONTROL_PIN + ":MANUAL").
 *
 *  Required Arduino Libraries (install via Library Manager):
 *    1. OneWire (by Jim Studt / Paul Stoffregen)
 *    2. DallasTemperature (by Miles Burton)
 *    3. DHT sensor library (by Adafruit) + Adafruit Unified Sensor
 *    4. Firebase Arduino Client Library for ESP8266 and ESP32 (by Mobizt)
 *
 *  Board Package:
 *    - esp32 by Espressif Systems (select "ESP32 Dev Module")
 * ============================================================================
 */

#include <WiFi.h>
#include <Preferences.h>
#include <time.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <DHT.h>
#include <Firebase_ESP_Client.h>
#include "mbedtls/sha256.h"
#include "mbedtls/version.h"

#include "addons/TokenHelper.h"
#include "addons/RTDBHelper.h"

// ============================================================================
// 1. USER CONFIGURATION — UPDATE BEFORE FLASHING
// ============================================================================
#define WIFI_SSID            "aerowater"
#define WIFI_PASSWORD        "12345678"

#define FIREBASE_API_KEY     "AIzaSyC4TYWA-j7H-hIjTG50wxiOgCVlyzvk0hU"
#define FIREBASE_DB_URL      "https://aerx-b535c-default-rtdb.asia-southeast1.firebasedatabase.app"

// Dedicated ESP32 Firebase Auth user (provisioned with deviceId claim!)
#define DEVICE_EMAIL         "esp32-aerx001@yourdomain.com"
#define DEVICE_PASSWORD      "STRONG_UNIQUE_DEVICE_PASSWORD"
#define DEVICE_ID            "aerx_001"

// Hardware-side Manual Compressor Authorization PIN (never stored in DB!)
#define MANUAL_CONTROL_PIN   "2027"

#define FIRMWARE_VERSION     "1.0.0"

// ============================================================================
// 2. PIN CONFIGURATION & RELAY POLARITY (ADJUST TO MATCH YOUR HARDWARE!)
// ============================================================================
#define PIN_DS18B20          4   // 1-Wire DATA (with 4.7K pull-up to 3.3V!)
#define PIN_DHT11            14  // DHT11 DATA (Ambient Temp & Humidity; add 10K pull-up if bare 4-pin sensor)
#define DHTTYPE              DHT11
#define PIN_RELAY_COMPRESSOR 25  // Relay Channel 1 — Compressor
#define PIN_RELAY_PUMP       26  // Relay Channel 2 — Water Pump
#define PIN_RELAY_FAN        27  // Relay Channel 3 — 12V Cooling Fan
#define PIN_BUZZER           33  // Active Piezo Buzzer

// Set true for most opto-isolated relay modules (LOW energizes relay).
// Set false for active-HIGH relay boards (HIGH energizes relay).
// ALWAYS verify on bench before connecting mains/compressor load!
#define RELAY_ACTIVE_LOW     true

const uint8_t RELAY_ON_LEVEL  = RELAY_ACTIVE_LOW ? LOW : HIGH;
const uint8_t RELAY_OFF_LEVEL = RELAY_ACTIVE_LOW ? HIGH : LOW;

// ============================================================================
// 3. TIMING CONSTANTS (ALL NON-BLOCKING millis())
// ============================================================================
const unsigned long SENSOR_READ_INTERVAL_MS    = 2000;
const unsigned long DHT_READ_INTERVAL_MS       = 2500; // DHT11 requires >= 2s between reads
const unsigned long TELEMETRY_PUSH_INTERVAL_MS = 3000;
const unsigned long HISTORY_PUSH_INTERVAL_MS   = 30000;
const unsigned long CONFIG_POLL_INTERVAL_MS    = 10000;
const unsigned long COMMAND_POLL_INTERVAL_MS   = 1000;
const unsigned long WIFI_RETRY_INTERVAL_MS     = 8000;
const uint8_t       MAX_SENSOR_ERRORS          = 3;

// ============================================================================
// 4. DATA STRUCTURES & GLOBALS
// ============================================================================
enum CycleState {
  STATE_IDLE,
  STATE_COOLING,
  STATE_DRAINING_REST,
  STATE_RESTART_EVAL,
  STATE_MANUAL,
  STATE_SENSOR_FAULT,
  STATE_EMERGENCY_STOP
};

struct SystemConfig {
  float temperatureThreshold       = -20.0f;
  uint32_t compressorOnDuration    = 300;   // seconds
  uint32_t compressorOffDuration   = 120;   // seconds
  uint32_t minCompressorOffTime    = 60;    // seconds
  uint32_t pumpTimeout             = 180;   // seconds
  uint32_t maxManualCompressorRun  = 600;   // seconds
  bool buzzerEnabled               = true;
  bool buzzerAlertThreshold        = true;
  bool buzzerAlertCycle            = true;
  bool buzzerAlertFault            = true;
  String defaultOperatingMode      = "AUTO";
};

struct BuzzerStep {
  bool on;
  unsigned long durationMs;
};

OneWire oneWire(PIN_DS18B20);
DallasTemperature sensors(&oneWire);
DHT dht(PIN_DHT11, DHTTYPE);
Preferences prefs;

FirebaseData fbData;
FirebaseAuth fbAuth;
FirebaseConfig fbConfig;
bool firebaseReady = false;

SystemConfig cfg;
CycleState cycleState = STATE_IDLE;
String operatingMode = "AUTO";

// Physical output states
bool compOn = false;
bool pumpOn = false;
bool fanOn  = false;
bool emergencyStopped = false;
bool sensorError = false;
bool sensorRequested = false;
uint8_t consecutiveSensorErrors = 0;

float currentTempC = NAN;
String sensorStatusStr = "OK";
float ambientTempC = NAN;      // DHT11 environmental temperature (°C)
float ambientHumidity = NAN;   // DHT11 relative humidity (%)
float tempDiffC = NAN;         // Difference: ambientTempC - currentTempC (°C)
String dhtStatusStr = "INIT";
uint8_t consecutiveDhtErrors = 0;
uint32_t totalCycles = 0;
uint64_t lastCycleAtMs = 0;
uint64_t activeCycleStartMs = 0;
float activeCycleStartTemp = 0.0f;
String lastProcessedCmdId = "";

// Timers
unsigned long lastSecTickMs       = 0;
unsigned long lastSensorCycleMs   = 0;
unsigned long sensorRequestAtMs   = 0;
unsigned long lastDhtReadMs       = 0;
unsigned long lastTelemetryMs     = 0;
unsigned long lastHistoryMs       = 0;
unsigned long lastConfigPollMs    = 0;
unsigned long lastCommandPollMs   = 0;
unsigned long lastWifiAttemptMs   = 0;
unsigned long phaseRemainingSec   = 0;
unsigned long phaseTotalSec       = 0;
unsigned long minOffRemainingSec  = 0;
unsigned long pumpRemainingSec    = 0;
unsigned long manualCompRemSec    = 0;
unsigned long bootUptimeSec       = 0;
bool offlineAlertSounded          = false;

// Deduplication ring buffer for command IDs
const uint8_t CMD_HISTORY_LEN = 12;
String seenCmdIds[CMD_HISTORY_LEN];
uint8_t seenCmdIdx = 0;

// Non-blocking buzzer pattern sequencer
const uint8_t BUZZER_QUEUE_MAX = 12;
BuzzerStep buzzerQueue[BUZZER_QUEUE_MAX];
uint8_t buzzerHead = 0, buzzerTail = 0;
bool buzzerActive = false;
unsigned long buzzerStepEndMs = 0;
String buzzerPatternName = "IDLE";

// Paths
String basePath;
String manualPinDigest;

// ============================================================================
// 5. HELPERS — TIME, HASHING, BUZZER, RELAYS
// ============================================================================
uint64_t epochMs() {
  struct timeval tv;
  gettimeofday(&tv, nullptr);
  if (tv.tv_sec < 1700000000) {
    return (uint64_t)millis(); // fallback before NTP sync
  }
  return (uint64_t)tv.tv_sec * 1000ULL + (tv.tv_usec / 1000ULL);
}

bool isClockSynced() {
  time_t now = time(nullptr);
  return now >= 1700000000;
}

String computeSha256Hex(const String &input) {
  uint8_t hash[32];
  mbedtls_sha256_context ctx;
  mbedtls_sha256_init(&ctx);
#if defined(MBEDTLS_VERSION_NUMBER) && (MBEDTLS_VERSION_NUMBER >= 0x03000000)
  // ESP32 Arduino Core 3.x (mbedTLS 3.x) removed the _ret suffix
  mbedtls_sha256_starts(&ctx, 0);
  mbedtls_sha256_update(&ctx, (const unsigned char *)input.c_str(), input.length());
  mbedtls_sha256_finish(&ctx, hash);
#else
  // ESP32 Arduino Core 2.x (mbedTLS 2.x)
  mbedtls_sha256_starts_ret(&ctx, 0);
  mbedtls_sha256_update_ret(&ctx, (const unsigned char *)input.c_str(), input.length());
  mbedtls_sha256_finish_ret(&ctx, hash);
#endif
  mbedtls_sha256_free(&ctx);

  char hex[65];
  for (int i = 0; i < 32; i++) {
    sprintf(&hex[i * 2], "%02x", hash[i]);
  }
  hex[64] = '\0';
  return String(hex);
}

bool isDuplicateCmd(const String &cmdId) {
  if (cmdId.length() == 0) return true;
  for (uint8_t i = 0; i < CMD_HISTORY_LEN; i++) {
    if (seenCmdIds[i] == cmdId) return true;
  }
  seenCmdIds[seenCmdIdx] = cmdId;
  seenCmdIdx = (seenCmdIdx + 1) % CMD_HISTORY_LEN;
  return false;
}

void enqueueBuzzerStep(bool on, unsigned long ms) {
  uint8_t next = (buzzerTail + 1) % BUZZER_QUEUE_MAX;
  if (next == buzzerHead) return;
  buzzerQueue[buzzerTail] = {on, ms};
  buzzerTail = next;
}

void playBuzzerPattern(const String &name, bool criticalOverride = false) {
  if (!cfg.buzzerEnabled && !criticalOverride) return;
  buzzerHead = buzzerTail = 0;
  buzzerPatternName = name;

  if (name == "THRESHOLD_REACHED") {
    enqueueBuzzerStep(true, 120); enqueueBuzzerStep(false, 90);
    enqueueBuzzerStep(true, 120); enqueueBuzzerStep(false, 50);
  } else if (name == "CYCLE_STARTED") {
    enqueueBuzzerStep(true, 180); enqueueBuzzerStep(false, 60);
  } else if (name == "CYCLE_COMPLETED") {
    enqueueBuzzerStep(true, 100); enqueueBuzzerStep(false, 80);
    enqueueBuzzerStep(true, 100); enqueueBuzzerStep(false, 80);
    enqueueBuzzerStep(true, 180); enqueueBuzzerStep(false, 50);
  } else if (name == "CYCLE_STOPPED") {
    enqueueBuzzerStep(true, 260); enqueueBuzzerStep(false, 60);
  } else if (name == "SENSOR_FAULT" || name == "EMERGENCY_STOP") {
    enqueueBuzzerStep(true, 250); enqueueBuzzerStep(false, 120);
    enqueueBuzzerStep(true, 250); enqueueBuzzerStep(false, 120);
    enqueueBuzzerStep(true, 400); enqueueBuzzerStep(false, 60);
  } else if (name == "WIFI_LOST") {
    enqueueBuzzerStep(true, 150); enqueueBuzzerStep(false, 150);
    enqueueBuzzerStep(true, 150); enqueueBuzzerStep(false, 60);
  } else {
    enqueueBuzzerStep(true, 120); enqueueBuzzerStep(false, 60);
  }
}

void serviceBuzzer() {
  unsigned long nowMs = millis();
  if (buzzerActive) {
    if (nowMs >= buzzerStepEndMs) {
      digitalWrite(PIN_BUZZER, LOW);
      buzzerActive = false;
    } else {
      return;
    }
  }
  if (buzzerHead != buzzerTail) {
    BuzzerStep st = buzzerQueue[buzzerHead];
    buzzerHead = (buzzerHead + 1) % BUZZER_QUEUE_MAX;
    digitalWrite(PIN_BUZZER, st.on ? HIGH : LOW);
    buzzerActive = true;
    buzzerStepEndMs = nowMs + st.durationMs;
  } else if (buzzerPatternName != "IDLE") {
    buzzerPatternName = "IDLE";
  }
}

void setRelayCompressor(bool on) {
  if (compOn && !on) {
    // Engage anti-short-cycle lock every time compressor stops
    minOffRemainingSec = cfg.minCompressorOffTime;
  }
  compOn = on;
  digitalWrite(PIN_RELAY_COMPRESSOR, on ? RELAY_ON_LEVEL : RELAY_OFF_LEVEL);
}

void setRelayPump(bool on) {
  pumpOn = on;
  digitalWrite(PIN_RELAY_PUMP, on ? RELAY_ON_LEVEL : RELAY_OFF_LEVEL);
  pumpRemainingSec = on ? cfg.pumpTimeout : 0;
}

void setRelayFan(bool on) {
  fanOn = on;
  digitalWrite(PIN_RELAY_FAN, on ? RELAY_ON_LEVEL : RELAY_OFF_LEVEL);
}

void forceAllRelaysSafeOff() {
  setRelayCompressor(false);
  setRelayPump(false);
  setRelayFan(false);
  manualCompRemSec = 0;
}

String cycleStateToString(CycleState s) {
  switch (s) {
    case STATE_IDLE:           return "IDLE";
    case STATE_COOLING:        return "COOLING";
    case STATE_DRAINING_REST:  return "DRAINING_REST";
    case STATE_RESTART_EVAL:   return "RESTART_EVAL";
    case STATE_MANUAL:         return "MANUAL";
    case STATE_SENSOR_FAULT:   return "SENSOR_FAULT";
    case STATE_EMERGENCY_STOP: return "EMERGENCY_STOP";
    default:                   return "IDLE";
  }
}

// ============================================================================
// 6. NVS PERSISTENCE (SURVIVES POWER LOSS & WI-FI OUTAGES)
// ============================================================================
void loadPersistedState() {
  prefs.begin("aerx_cfg", true);
  cfg.temperatureThreshold      = prefs.getFloat("thresh", -20.0f);
  cfg.compressorOnDuration      = prefs.getUInt("onDur", 300);
  cfg.compressorOffDuration     = prefs.getUInt("offDur", 120);
  cfg.minCompressorOffTime      = prefs.getUInt("minOff", 60);
  cfg.pumpTimeout               = prefs.getUInt("pumpTo", 180);
  cfg.maxManualCompressorRun    = prefs.getUInt("manMax", 600);
  cfg.buzzerEnabled             = prefs.getBool("buzEn", true);
  cfg.buzzerAlertThreshold      = prefs.getBool("buzTh", true);
  cfg.buzzerAlertCycle          = prefs.getBool("buzCy", true);
  cfg.buzzerAlertFault          = prefs.getBool("buzFt", true);
  totalCycles                   = prefs.getUInt("cycles", 0);
  prefs.end();
}

void savePersistedConfig() {
  prefs.begin("aerx_cfg", false);
  prefs.putFloat("thresh", cfg.temperatureThreshold);
  prefs.putUInt("onDur", cfg.compressorOnDuration);
  prefs.putUInt("offDur", cfg.compressorOffDuration);
  prefs.putUInt("minOff", cfg.minCompressorOffTime);
  prefs.putUInt("pumpTo", cfg.pumpTimeout);
  prefs.putUInt("manMax", cfg.maxManualCompressorRun);
  prefs.putBool("buzEn", cfg.buzzerEnabled);
  prefs.putBool("buzTh", cfg.buzzerAlertThreshold);
  prefs.putBool("buzCy", cfg.buzzerAlertCycle);
  prefs.putBool("buzFt", cfg.buzzerAlertFault);
  prefs.end();
}

void saveCycleCount() {
  prefs.begin("aerx_cfg", false);
  prefs.putUInt("cycles", totalCycles);
  prefs.end();
}

// ============================================================================
// 7. FIREBASE LOGGING HELPERS
// ============================================================================
void pushAlert(const String &type, const String &severity, const String &title, const String &msg) {
  if (!Firebase.ready()) return;
  FirebaseJson json;
  json.set("type", type);
  json.set("severity", severity);
  json.set("title", title);
  json.set("message", msg);
  json.set("temperature", isnan(currentTempC) ? -127.0f : currentTempC);
  json.set("timestamp", (double)epochMs());
  json.set("acknowledged", false);
  json.set("source", "ESP32");
  Firebase.RTDB.pushJSON(&fbData, basePath + "/alerts", &json);
}

void pushCycleRecord(const String &status, const String &mode, const String &reason) {
  if (!Firebase.ready()) return;
  FirebaseJson json;
  json.set("cycleNumber", (int)totalCycles);
  json.set("startTime", (double)activeCycleStartMs);
  json.set("endTime", (double)epochMs());
  json.set("startTemp", activeCycleStartTemp);
  json.set("endTemp", isnan(currentTempC) ? 0.0f : currentTempC);
  json.set("durationSeconds", (int)cfg.compressorOnDuration);
  json.set("restDurationSeconds", (int)cfg.compressorOffDuration);
  json.set("mode", mode);
  json.set("status", status);
  json.set("reason", reason);
  Firebase.RTDB.pushJSON(&fbData, basePath + "/history/cycles", &json);
}

void writeAck(const String &channel, const String &cmdId, const String &status, const String &reason, bool actualState) {
  if (!Firebase.ready()) return;
  FirebaseJson json;
  json.set("cmdId", cmdId);
  json.set("status", status);
  json.set("reason", reason);
  json.set("actualState", actualState);
  json.set("executedAt", (double)epochMs());
  Firebase.RTDB.setJSON(&fbData, basePath + "/commandAcks/" + channel, &json);
}

void pushStatusNow() {
  if (!Firebase.ready()) return;
  FirebaseJson json;
  json.set("compressor", compOn);
  json.set("pump", pumpOn);
  json.set("fan", fanOn);
  json.set("buzzer", buzzerActive || buzzerHead != buzzerTail);
  json.set("buzzerPattern", buzzerPatternName);
  json.set("operatingMode", operatingMode);
  json.set("cycleState", cycleStateToString(cycleState));
  json.set("remainingSeconds", (int)phaseRemainingSec);
  json.set("phaseTotalSeconds", (int)phaseTotalSec);
  json.set("totalCycles", (int)totalCycles);
  json.set("lastCycleAt", (double)lastCycleAtMs);
  json.set("online", true);
  json.set("lastHeartbeat", (double)epochMs());
  json.set("sensorError", sensorError);
  json.set("emergencyStopped", emergencyStopped);
  json.set("minOffRemainingSeconds", (int)minOffRemainingSec);
  json.set("pumpRemainingSeconds", (int)pumpRemainingSec);
  json.set("firmwareVersion", FIRMWARE_VERSION);
  json.set("wifiRssi", (int)WiFi.RSSI());
  json.set("uptimeSeconds", (int)bootUptimeSec);
  json.set("activeCommandId", lastProcessedCmdId);
  Firebase.RTDB.setJSON(&fbData, basePath + "/status", &json);
}

void pushTelemetryNow() {
  if (!Firebase.ready()) return;
  FirebaseJson json;
  json.set("temperature", isnan(currentTempC) ? -127.0f : currentTempC);
  json.set("sensorStatus", sensorStatusStr);
  json.set("dhtStatus", dhtStatusStr);
  if (!isnan(ambientTempC)) {
    json.set("ambientTemperature", ambientTempC);
  }
  if (!isnan(ambientHumidity)) {
    json.set("humidity", ambientHumidity);
  }
  if (!isnan(tempDiffC)) {
    json.set("tempDiff", tempDiffC);
  }
  json.set("timestamp", (double)epochMs());
  Firebase.RTDB.setJSON(&fbData, basePath + "/telemetry", &json);
}

void pushTempHistory() {
  if (!Firebase.ready() || sensorError || isnan(currentTempC)) return;
  FirebaseJson json;
  json.set("temperature", currentTempC);
  json.set("sensorStatus", "OK");
  if (!isnan(ambientTempC)) {
    json.set("ambientTemperature", ambientTempC);
  }
  if (!isnan(ambientHumidity)) {
    json.set("humidity", ambientHumidity);
  }
  if (!isnan(tempDiffC)) {
    json.set("tempDiff", tempDiffC);
  }
  json.set("timestamp", (double)epochMs());
  Firebase.RTDB.pushJSON(&fbData, basePath + "/history/temperature", &json);
}

void updateTempDiff() {
  if (!isnan(currentTempC) && !sensorError && !isnan(ambientTempC)) {
    tempDiffC = ambientTempC - currentTempC; // Ambient (DHT11) - Coil (DS18B20)
  } else {
    tempDiffC = NAN;
  }
}

void printSensorReadings() {
  Serial.print("[SENSOR] Coil (DS18B20): ");
  if (sensorError || isnan(currentTempC)) Serial.print("ERR");
  else { Serial.print(currentTempC, 1); Serial.print("°C"); }

  Serial.print(" | Env (DHT11): ");
  if (isnan(ambientTempC)) Serial.print("ERR");
  else { Serial.print(ambientTempC, 1); Serial.print("°C"); }

  Serial.print(" | Humidity: ");
  if (isnan(ambientHumidity)) Serial.print("ERR");
  else { Serial.print(ambientHumidity, 1); Serial.print("%"); }

  Serial.print(" | Diff (Env-Coil): ");
  if (isnan(tempDiffC)) Serial.println("N/A");
  else { Serial.print(tempDiffC, 1); Serial.println("°C"); }
}

// ============================================================================
// 8. NON-BLOCKING DS18B20 & DHT11 ACQUISITION
// ============================================================================
void serviceDht11() {
  unsigned long nowMs = millis();
  if (nowMs - lastDhtReadMs < DHT_READ_INTERVAL_MS) return;
  lastDhtReadMs = nowMs;

  float h = dht.readHumidity();
  float t = dht.readTemperature(); // Celsius

  bool invalid = isnan(h) || isnan(t) || h < 0.0f || h > 100.0f || t < -20.0f || t > 80.0f;
  if (invalid) {
    consecutiveDhtErrors++;
    if (consecutiveDhtErrors >= MAX_SENSOR_ERRORS) {
      dhtStatusStr = "ERROR";
      ambientTempC = NAN;
      ambientHumidity = NAN;
      updateTempDiff();
    }
  } else {
    consecutiveDhtErrors = 0;
    ambientTempC = t;
    ambientHumidity = h;
    dhtStatusStr = "OK";
    updateTempDiff();
  }
  printSensorReadings();
}
void serviceSensor() {
  unsigned long nowMs = millis();
  if (!sensorRequested && (nowMs - lastSensorCycleMs >= SENSOR_READ_INTERVAL_MS)) {
    sensors.requestTemperatures();
    sensorRequested = true;
    sensorRequestAtMs = nowMs;
    lastSensorCycleMs = nowMs;
    return;
  }

  // 12-bit DS18B20 conversion takes <= 750ms
  if (sensorRequested && (nowMs - sensorRequestAtMs >= 800)) {
    sensorRequested = false;
    float temp = sensors.getTempCByIndex(0);

    bool invalid = (temp == DEVICE_DISCONNECTED_C) || (temp <= -55.0f) || (temp >= 85.0f) || isnan(temp);
    if (invalid) {
      consecutiveSensorErrors++;
      if (consecutiveSensorErrors >= MAX_SENSOR_ERRORS) {
        currentTempC = -127.0f;
        sensorStatusStr = (temp == DEVICE_DISCONNECTED_C) ? "DISCONNECTED" : "INVALID";
        if (!sensorError) {
          sensorError = true;
          updateTempDiff();
          setRelayCompressor(false);
          cycleState = STATE_SENSOR_FAULT;
          phaseRemainingSec = 0;
          phaseTotalSec = 0;
          if (cfg.buzzerAlertFault) playBuzzerPattern("SENSOR_FAULT", true);
          pushAlert("SENSOR_FAILURE", "critical", "DS18B20 Sensor Failure",
                    "Invalid reading detected. Compressor shut down for hardware safety.");
          pushStatusNow();
        }
      }
    } else {
      consecutiveSensorErrors = 0;
      currentTempC = temp;
      sensorStatusStr = "OK";
      updateTempDiff();
      if (sensorError) {
        sensorError = false;
        cycleState = emergencyStopped ? STATE_EMERGENCY_STOP : (operatingMode == "MANUAL" ? STATE_MANUAL : STATE_IDLE);
        pushAlert("SENSOR_RECOVERED", "normal", "DS18B20 Sensor Restored", "Valid temperature readings resumed.");
        pushStatusNow();
      }
    }
  }
}

// ============================================================================
// 9. AUTONOMOUS 4-STATE COMPRESSOR STATE MACHINE (1 Hz TICK)
// ============================================================================
void serviceStateMachineOneSecond() {
  bootUptimeSec++;

  if (minOffRemainingSec > 0 && !compOn) {
    minOffRemainingSec--;
  }

  // Water pump safety timeout (Relay 2 is strictly manual)
  if (pumpOn && pumpRemainingSec > 0) {
    pumpRemainingSec--;
    if (pumpRemainingSec == 0) {
      setRelayPump(false);
      playBuzzerPattern("CYCLE_STOPPED");
      pushAlert("PUMP_TIMEOUT", "warning", "Water Pump Safety Timeout",
                "Relay 2 stopped automatically after reaching max run duration.");
    }
  }

  if (sensorError || emergencyStopped) {
    return;
  }

  if (operatingMode == "MANUAL") {
    if (compOn && manualCompRemSec > 0) {
      manualCompRemSec--;
      phaseRemainingSec = manualCompRemSec;
      if (manualCompRemSec == 0) {
        setRelayCompressor(false);
        playBuzzerPattern("CYCLE_STOPPED");
        pushAlert("MANUAL_SAFETY_LIMIT", "warning", "Manual Compressor Safety Timeout",
                  "Compressor turned OFF automatically after max manual run duration.");
      }
    }
    return;
  }

  // AUTO MODE — 4-state control loop
  switch (cycleState) {
    case STATE_IDLE:
      phaseRemainingSec = 0;
      phaseTotalSec = 0;
      if (!isnan(currentTempC) && currentTempC <= cfg.temperatureThreshold && minOffRemainingSec == 0) {
        if (cfg.buzzerAlertThreshold) playBuzzerPattern("THRESHOLD_REACHED");
        pushAlert("THRESHOLD_REACHED", "info", "Temperature Threshold Reached",
                  "DS18B20 reached " + String(currentTempC, 1) + "°C. Starting cooling cycle.");

        cycleState = STATE_COOLING;
        setRelayCompressor(true);
        phaseRemainingSec = cfg.compressorOnDuration;
        phaseTotalSec = cfg.compressorOnDuration;
        activeCycleStartMs = epochMs();
        activeCycleStartTemp = currentTempC;
        if (cfg.buzzerAlertCycle) playBuzzerPattern("CYCLE_STARTED");
      }
      break;

    case STATE_COOLING:
      if (phaseRemainingSec > 0) phaseRemainingSec--;
      if (phaseRemainingSec == 0) {
        setRelayCompressor(false);
        cycleState = STATE_DRAINING_REST;
        phaseRemainingSec = cfg.compressorOffDuration;
        phaseTotalSec = cfg.compressorOffDuration;
        totalCycles++;
        lastCycleAtMs = epochMs();
        saveCycleCount();
        pushCycleRecord("COMPLETED", "AUTO", "Normal cooling cycle completed");
        if (cfg.buzzerAlertCycle) playBuzzerPattern("CYCLE_COMPLETED");
        pushAlert("CYCLE_COMPLETE", "normal", "Cooling Cycle #" + String(totalCycles) + " Completed",
                  "Compressor stopped. Drain/rest countdown active.");
      }
      break;

    case STATE_DRAINING_REST:
      if (phaseRemainingSec > 0) phaseRemainingSec--;
      if (phaseRemainingSec == 0) {
        cycleState = STATE_RESTART_EVAL;
        phaseTotalSec = 0;
      }
      break;

    case STATE_RESTART_EVAL:
      if (!isnan(currentTempC) && currentTempC <= cfg.temperatureThreshold && minOffRemainingSec == 0) {
        cycleState = STATE_COOLING;
        setRelayCompressor(true);
        phaseRemainingSec = cfg.compressorOnDuration;
        phaseTotalSec = cfg.compressorOnDuration;
        activeCycleStartMs = epochMs();
        activeCycleStartTemp = currentTempC;
        if (cfg.buzzerAlertCycle) playBuzzerPattern("CYCLE_STARTED");
      } else {
        cycleState = STATE_IDLE;
        phaseRemainingSec = 0;
        phaseTotalSec = 0;
      }
      break;

    default:
      cycleState = STATE_IDLE;
      break;
  }
}

// ============================================================================
// 10. FIREBASE CONFIG SYNC & COMMAND PROCESSING
// ============================================================================
void syncConfigFromFirebase() {
  if (!Firebase.ready()) return;
  if (!Firebase.RTDB.getJSON(&fbData, basePath + "/config")) return;
  FirebaseJson &json = fbData.jsonObject();
  FirebaseJsonData val;
  bool changed = false;

  if (json.get(val, "temperatureThreshold") && val.success) {
    float v = val.floatValue;
    if (v >= -50.0f && v <= 50.0f && v != cfg.temperatureThreshold) { cfg.temperatureThreshold = v; changed = true; }
  }
  if (json.get(val, "compressorOnDuration") && val.success) {
    uint32_t v = (uint32_t)val.intValue;
    if (v >= 30 && v <= 7200 && v != cfg.compressorOnDuration) { cfg.compressorOnDuration = v; changed = true; }
  }
  if (json.get(val, "compressorOffDuration") && val.success) {
    uint32_t v = (uint32_t)val.intValue;
    if (v >= 30 && v <= 7200 && v != cfg.compressorOffDuration) { cfg.compressorOffDuration = v; changed = true; }
  }
  if (json.get(val, "minimumCompressorOffTime") && val.success) {
    uint32_t v = (uint32_t)val.intValue;
    if (v >= 30 && v <= 3600 && v != cfg.minCompressorOffTime) { cfg.minCompressorOffTime = v; changed = true; }
  }
  if (json.get(val, "pumpTimeout") && val.success) {
    uint32_t v = (uint32_t)val.intValue;
    if (v >= 10 && v <= 3600 && v != cfg.pumpTimeout) { cfg.pumpTimeout = v; changed = true; }
  }
  if (json.get(val, "maxManualCompressorDuration") && val.success) {
    uint32_t v = (uint32_t)val.intValue;
    if (v >= 30 && v <= 3600 && v != cfg.maxManualCompressorRun) { cfg.maxManualCompressorRun = v; changed = true; }
  }
  if (json.get(val, "buzzerEnabled") && val.success) cfg.buzzerEnabled = val.boolValue;
  if (json.get(val, "buzzerAlertThreshold") && val.success) cfg.buzzerAlertThreshold = val.boolValue;
  if (json.get(val, "buzzerAlertCycle") && val.success) cfg.buzzerAlertCycle = val.boolValue;
  if (json.get(val, "buzzerAlertFault") && val.success) cfg.buzzerAlertFault = val.boolValue;

  if (changed) {
    savePersistedConfig();
    Serial.printf("[CFG] Synced thresh=%.1f on=%u off=%u minOff=%u\n",
                  cfg.temperatureThreshold, cfg.compressorOnDuration, cfg.compressorOffDuration, cfg.minCompressorOffTime);
  }
}

bool isCommandFresh(FirebaseJson &cmdJson) {
  if (!isClockSynced()) return true; // avoid rejecting before NTP finishes
  FirebaseJsonData exp;
  if (!cmdJson.get(exp, "expiresAt") || !exp.success) return true;
  uint64_t expiresAt = (uint64_t)exp.doubleValue;
  return epochMs() <= expiresAt;
}

void processCommands() {
  if (!Firebase.ready()) return;
  String cmdsPath = basePath + "/commands";
  if (!Firebase.RTDB.getJSON(&fbData, cmdsPath)) return;
  FirebaseJson &root = fbData.jsonObject();
  FirebaseJsonData chData;

  // --- Emergency Stop ---
  if (root.get(chData, "emergencyStop") && chData.success && chData.type == "object") {
    FirebaseJson cmd;
    chData.getJSON(cmd);
    FirebaseJsonData idD, actD;
    if (cmd.get(idD, "cmdId") && cmd.get(actD, "action")) {
      String cmdId = idD.stringValue;
      String action = actD.stringValue;
      if (!isDuplicateCmd(cmdId)) {
        lastProcessedCmdId = cmdId;
        if (!isCommandFresh(cmd)) {
          writeAck("emergencyStop", cmdId, "rejected", "Command expired", emergencyStopped);
        } else if (action == "STOP") {
          forceAllRelaysSafeOff();
          emergencyStopped = true;
          operatingMode = "AUTO";
          cycleState = STATE_EMERGENCY_STOP;
          phaseRemainingSec = 0;
          playBuzzerPattern("EMERGENCY_STOP", true);
          pushAlert("EMERGENCY_STOP", "critical", "Emergency Stop Executed", "All 3 relays de-energized by operator.");
          writeAck("emergencyStop", cmdId, "accepted", "All relays OFF", true);
        } else if (action == "RESET") {
          emergencyStopped = false;
          cycleState = sensorError ? STATE_SENSOR_FAULT : STATE_IDLE;
          pushAlert("ESTOP_RESET", "normal", "Emergency Stop Cleared", "System returned to monitoring.");
          writeAck("emergencyStop", cmdId, "accepted", "Emergency stop cleared", false);
        }
        Firebase.RTDB.deleteNode(&fbData, cmdsPath + "/emergencyStop");
        pushStatusNow();
      }
    }
  }

  // --- Relay 1: Compressor (Hardware SHA-256 PIN verification!) ---
  if (root.get(chData, "compressor") && chData.success && chData.type == "object") {
    FirebaseJson cmd;
    chData.getJSON(cmd);
    FirebaseJsonData idD, actD, pinD;
    if (cmd.get(idD, "cmdId") && cmd.get(actD, "action") && cmd.get(pinD, "pinHash")) {
      String cmdId = idD.stringValue;
      String action = actD.stringValue;
      String pinHash = pinD.stringValue;
      pinHash.toLowerCase();

      if (!isDuplicateCmd(cmdId)) {
        lastProcessedCmdId = cmdId;
        if (!isCommandFresh(cmd)) {
          writeAck("compressor", cmdId, "rejected", "Command expired", compOn);
        } else if (pinHash != manualPinDigest) {
          writeAck("compressor", cmdId, "rejected", "Invalid manual control PIN", compOn);
          pushAlert("PIN_REJECTED", "warning", "Invalid Manual PIN", "Rejected compressor command on ESP32.");
        } else if (action == "VERIFY_PIN") {
          writeAck("compressor", cmdId, "accepted", "PIN verified by hardware", compOn);
        } else if (action == "EXIT_MANUAL") {
          setRelayCompressor(false);
          operatingMode = "AUTO";
          cycleState = emergencyStopped ? STATE_EMERGENCY_STOP : (sensorError ? STATE_SENSOR_FAULT : STATE_IDLE);
          phaseRemainingSec = 0;
          manualCompRemSec = 0;
          writeAck("compressor", cmdId, "accepted", "Returned to AUTO mode", false);
        } else if (action == "ON") {
          if (emergencyStopped) {
            writeAck("compressor", cmdId, "rejected", "Emergency stop is active", false);
          } else if (sensorError) {
            writeAck("compressor", cmdId, "rejected", "DS18B20 sensor fault active", false);
          } else if (minOffRemainingSec > 0) {
            writeAck("compressor", cmdId, "rejected", "Min-OFF lock active (" + String(minOffRemainingSec) + "s)", false);
          } else {
            operatingMode = "MANUAL";
            cycleState = STATE_MANUAL;
            setRelayCompressor(true);
            manualCompRemSec = cfg.maxManualCompressorRun;
            phaseRemainingSec = manualCompRemSec;
            phaseTotalSec = manualCompRemSec;
            if (cfg.buzzerAlertCycle) playBuzzerPattern("CYCLE_STARTED");
            writeAck("compressor", cmdId, "accepted", "Compressor ON (max " + String(manualCompRemSec) + "s)", true);
          }
        } else if (action == "OFF") {
          operatingMode = "MANUAL";
          cycleState = STATE_MANUAL;
          setRelayCompressor(false);
          manualCompRemSec = 0;
          phaseRemainingSec = 0;
          if (cfg.buzzerAlertCycle) playBuzzerPattern("CYCLE_STOPPED");
          writeAck("compressor", cmdId, "accepted", "Compressor OFF (min-OFF " + String(minOffRemainingSec) + "s)", false);
        }
        // Immediately delete command node so pinHash never lingers in RTDB
        Firebase.RTDB.deleteNode(&fbData, cmdsPath + "/compressor");
        pushStatusNow();
      }
    }
  }

  // --- Relay 2: Water Pump (Manual + safety timeout) ---
  if (root.get(chData, "pump") && chData.success && chData.type == "object") {
    FirebaseJson cmd;
    chData.getJSON(cmd);
    FirebaseJsonData idD, actD;
    if (cmd.get(idD, "cmdId") && cmd.get(actD, "action")) {
      String cmdId = idD.stringValue;
      String action = actD.stringValue;
      if (!isDuplicateCmd(cmdId)) {
        lastProcessedCmdId = cmdId;
        if (!isCommandFresh(cmd)) {
          writeAck("pump", cmdId, "rejected", "Command expired", pumpOn);
        } else if (action == "ON") {
          if (emergencyStopped) {
            writeAck("pump", cmdId, "rejected", "Emergency stop is active", false);
          } else {
            setRelayPump(true);
            writeAck("pump", cmdId, "accepted", "Water pump ON (" + String(cfg.pumpTimeout) + "s limit)", true);
          }
        } else if (action == "OFF") {
          setRelayPump(false);
          writeAck("pump", cmdId, "accepted", "Water pump OFF", false);
        }
        Firebase.RTDB.deleteNode(&fbData, cmdsPath + "/pump");
        pushStatusNow();
      }
    }
  }

  // --- Relay 3: 12V Cooling Fan (Manual) ---
  if (root.get(chData, "fan") && chData.success && chData.type == "object") {
    FirebaseJson cmd;
    chData.getJSON(cmd);
    FirebaseJsonData idD, actD;
    if (cmd.get(idD, "cmdId") && cmd.get(actD, "action")) {
      String cmdId = idD.stringValue;
      String action = actD.stringValue;
      if (!isDuplicateCmd(cmdId)) {
        lastProcessedCmdId = cmdId;
        if (!isCommandFresh(cmd)) {
          writeAck("fan", cmdId, "rejected", "Command expired", fanOn);
        } else if (action == "ON") {
          if (emergencyStopped) {
            writeAck("fan", cmdId, "rejected", "Emergency stop is active", false);
          } else {
            setRelayFan(true);
            writeAck("fan", cmdId, "accepted", "Cooling fan ON", true);
          }
        } else if (action == "OFF") {
          setRelayFan(false);
          writeAck("fan", cmdId, "accepted", "Cooling fan OFF", false);
        }
        Firebase.RTDB.deleteNode(&fbData, cmdsPath + "/fan");
        pushStatusNow();
      }
    }
  }

  // --- Buzzer Test ---
  if (root.get(chData, "buzzerTest") && chData.success && chData.type == "object") {
    FirebaseJson cmd;
    chData.getJSON(cmd);
    FirebaseJsonData idD;
    if (cmd.get(idD, "cmdId")) {
      String cmdId = idD.stringValue;
      if (!isDuplicateCmd(cmdId)) {
        playBuzzerPattern("TEST_CHIME", true);
        writeAck("buzzerTest", cmdId, "accepted", "Buzzer chime executed", true);
        Firebase.RTDB.deleteNode(&fbData, cmdsPath + "/buzzerTest");
      }
    }
  }
}

// ============================================================================
// 11. WI-FI & FIREBASE SETUP
// ============================================================================
void initWiFiAndTime() {
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  configTime(0, 0, "pool.ntp.org", "time.nist.gov");
  lastWifiAttemptMs = millis();
  Serial.printf("[WIFI] Connecting to %s...\n", WIFI_SSID);
}

void initFirebase() {
  fbConfig.api_key = FIREBASE_API_KEY;
  fbConfig.database_url = FIREBASE_DB_URL;
  fbAuth.user.email = DEVICE_EMAIL;
  fbAuth.user.password = DEVICE_PASSWORD;
  fbConfig.token_status_callback = tokenStatusCallback;
  fbConfig.timeout.serverResponse = 5000;

  Firebase.begin(&fbConfig, &fbAuth);
  Firebase.reconnectWiFi(true);
  firebaseReady = true;
}

// ============================================================================
// 12. ARDUINO SETUP & MAIN LOOP (100% NON-BLOCKING)
// ============================================================================
void setup() {
  // 1. Force safe OFF state BEFORE anything else (prevents relay chatter on boot)
  digitalWrite(PIN_RELAY_COMPRESSOR, RELAY_OFF_LEVEL);
  digitalWrite(PIN_RELAY_PUMP, RELAY_OFF_LEVEL);
  digitalWrite(PIN_RELAY_FAN, RELAY_OFF_LEVEL);
  digitalWrite(PIN_BUZZER, LOW);

  pinMode(PIN_RELAY_COMPRESSOR, OUTPUT);
  pinMode(PIN_RELAY_PUMP, OUTPUT);
  pinMode(PIN_RELAY_FAN, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT);

  Serial.begin(115200);
  Serial.println("\n=== AERX WATER ESP32 FIRMWARE v" FIRMWARE_VERSION " ===");

  basePath = String("devices/") + DEVICE_ID;
  manualPinDigest = computeSha256Hex(String("AERX:") + MANUAL_CONTROL_PIN + ":MANUAL");

  loadPersistedState();

  // Start DS18B20 in non-blocking async mode & DHT11 environmental sensor
  sensors.begin();
  sensors.setResolution(12);
  sensors.setWaitForConversion(false);
  dht.begin();

  initWiFiAndTime();
  initFirebase();
  playBuzzerPattern("CYCLE_STARTED");
}

void loop() {
  unsigned long nowMs = millis();

  // Always service local safety, buzzer, and temperature sensors regardless of Wi-Fi
  serviceBuzzer();
  serviceSensor();
  serviceDht11();

  if (nowMs - lastSecTickMs >= 1000) {
    lastSecTickMs = nowMs;
    serviceStateMachineOneSecond();
  }

  // Wi-Fi reconnect handling
  if (WiFi.status() != WL_CONNECTED) {
    if (!offlineAlertSounded && bootUptimeSec > 20) {
      offlineAlertSounded = true;
      if (cfg.buzzerAlertFault) playBuzzerPattern("WIFI_LOST");
    }
    if (nowMs - lastWifiAttemptMs >= WIFI_RETRY_INTERVAL_MS) {
      lastWifiAttemptMs = nowMs;
      Serial.println("[WIFI] Reconnecting...");
      WiFi.disconnect();
      WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    }
    return;
  } else if (offlineAlertSounded) {
    offlineAlertSounded = false;
    Serial.println("[WIFI] Reconnected!");
  }

  if (!firebaseReady || !Firebase.ready()) return;

  // Poll incoming commands quickly for responsive relay control
  if (nowMs - lastCommandPollMs >= COMMAND_POLL_INTERVAL_MS) {
    lastCommandPollMs = nowMs;
    processCommands();
  }

  // Periodic telemetry & status updates
  if (nowMs - lastTelemetryMs >= TELEMETRY_PUSH_INTERVAL_MS) {
    lastTelemetryMs = nowMs;
    pushTelemetryNow();
    pushStatusNow();
  }

  // Sync admin config changes
  if (nowMs - lastConfigPollMs >= CONFIG_POLL_INTERVAL_MS) {
    lastConfigPollMs = nowMs;
    syncConfigFromFirebase();
  }

  // Push temperature analytics history point
  if (nowMs - lastHistoryMs >= HISTORY_PUSH_INTERVAL_MS) {
    lastHistoryMs = nowMs;
    pushTempHistory();
  }
}
