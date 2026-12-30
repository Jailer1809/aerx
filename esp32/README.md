# AERX WATER — ESP32 Hardware Wiring & Flashing Guide

## 1. Bill of Materials
- **ESP32 DevKit V1** (30-pin or 38-pin)
- **DS18B20** waterproof temperature sensor probe (coil / cooling surface)
- **4.7KΩ resistor** (1/4W, required pull-up between DS18B20 DATA and 3.3V)
- **DHT11** temperature & humidity sensor (environmental / ambient air; add a 10KΩ pull-up resistor if using a bare 4-pin module)
- **3-Channel Relay Module** (5V opto-isolated recommended — check active-LOW vs active-HIGH!)
- **Compressor** (wired via relay + proper contactor/overload protection for mains AC!)
- **Water Pump** (wired via Relay 2)
- **12V Cooling Fan** (wired via Relay 3)
- **Active Piezo Buzzer** (3.3V/5V compatible, or driven via NPN transistor)

> **ELECTRICAL SAFETY WARNING:** If your compressor uses AC mains voltage (110V/230V), enclose all high-voltage terminals, fuse the supply, use an appropriately rated contactor/relay for inductive compressor inrush current, and have wiring checked by a qualified electrician.

---

## 2. Default GPIO Pin Assignment

| Component | Signal | ESP32 GPIO | Notes |
|---|---|---|---|
| DS18B20 | VCC | `3.3V` | Never connect DATA directly to 5V |
| DS18B20 | GND | `GND` | Common ground |
| DS18B20 | DATA | `GPIO 4` | **4.7KΩ resistor between GPIO 4 and 3.3V** |
| DHT11 | VCC | `3.3V` | Environmental temp & humidity |
| DHT11 | GND | `GND` | Common ground |
| DHT11 | DATA | `GPIO 14` | 10KΩ pull-up if bare 4-pin sensor |
| Relay 1 | IN1 (Compressor) | `GPIO 25` | Auto FSM / PIN manual override |
| Relay 2 | IN2 (Water Pump) | `GPIO 26` | Manual only + safety timeout |
| Relay 3 | IN3 (12V Fan) | `GPIO 27` | Manual only |
| Buzzer | (+) Signal | `GPIO 33` | Active buzzer |

All pin numbers can be edited in Section 2 of [`aerx_water.ino`](./aerx_water.ino).

### ASCII Wiring Diagram

```
                 +-------------------+
                 |   ESP32 DevKit    |
    3.3V --------+ 3V3          G25  +---> Relay CH1 IN (Compressor)
     |           |              G26  +---> Relay CH2 IN (Water Pump)
   [4.7K]        |              G27  +---> Relay CH3 IN (12V Fan)
     |           |              G33  +---> Active Buzzer (+)
    DATA --------+ G4           GND  +---> Common GND (Sensor, Relays, Buzzer)
   (DS18B20)     |              G14  +---> DHT11 DATA (Ambient Temp & Humidity)
                 +-------------------+
```

---

## 3. Verify Relay Polarity BEFORE Connecting Loads

Before connecting the compressor, pump, or fan:
1. Check whether your relay board turns ON when IN is pulled **LOW** (most blue Songle opto-isolated modules) or **HIGH**.
2. Set `#define RELAY_ACTIVE_LOW true` (active LOW) or `false` (active HIGH) in `aerx_water.ino`.
3. Power on the ESP32 with **no loads connected** and confirm all 3 relay LEDs stay **OFF** at boot.

---

## 4. Arduino IDE Setup

1. Install **Arduino IDE 2.x**.
2. Go to **File → Preferences** and add the ESP32 board URL:
   `https://espressif.github.io/arduino-esp32/package_esp32_index.json`
3. Open **Tools → Board → Boards Manager**, install **esp32 by Espressif Systems**.
4. Open **Sketch → Include Library → Manage Libraries...** and install:
   - `OneWire`
   - `DallasTemperature`
   - `DHT sensor library` (by **Adafruit**) — accept prompt to also install `Adafruit Unified Sensor`
   - `Firebase Arduino Client Library for ESP8266 and ESP32` (by **Mobizt**)
5. Select **Tools → Board → ESP32 Dev Module** and your COM port.

---

## 5. Configure Credentials & PIN

In [`aerx_water.ino`](./aerx_water.ino), update Section 1:
- `WIFI_SSID` / `WIFI_PASSWORD`
- `FIREBASE_API_KEY` / `FIREBASE_DB_URL`
- `DEVICE_EMAIL` / `DEVICE_PASSWORD` — create a dedicated user in Firebase Auth and run `firebase/provision_admin.py --mode device ...` to assign `{ "deviceId": "aerx_001" }`.
- `MANUAL_CONTROL_PIN` — default is `"2027"`. Change it here to rotate the hardware PIN (no database change required!).

Upload the sketch and open **Serial Monitor at 115200 baud** to confirm Wi-Fi, NTP sync, Firebase sign-in, DS18B20 reading, and command processing.

---

## 6. Built-In Hardware Safety Features
- **Safe boot states:** Relays are written OFF before enabling `OUTPUT` pins.
- **Autonomous `millis()` state machine:** Continues running through Wi-Fi/browser disconnects.
- **NVS persistence:** Last valid config and total cycles survive power loss.
- **Anti-short-cycle lock:** `minimumCompressorOffTime` applies in both AUTO and MANUAL modes and after Emergency Stop.
- **Manual run limit:** `maxManualCompressorDuration` prevents indefinite continuous manual compressor runs.
- **Pump timeout:** Relay 2 auto-stops when `pumpTimeout` elapses.
- **Sensor fault protection:** 3 consecutive invalid/disconnected (`-127°C` / `85°C`) readings turn OFF the compressor immediately, trigger an alert, and chime the buzzer.
- **Command integrity:** Deduplicates `cmdId`, rejects expired commands, deletes sensitive command nodes after reading, and verifies SHA-256 PIN locally.
