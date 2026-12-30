# AERX WATER — Beyond Nature Limit

Complete full-stack Atmospheric Water Collection IoT platform built with **HTML5, CSS3, Vanilla JS (ES6 Modules), Firebase Authentication, Firebase Realtime Database, ESP32 Arduino Firmware, and Vercel**.

Designed for the **Firebase free Spark plan** and **Vercel free Hobby plan** (no paid APIs, no Cloud Functions, no build frameworks required).

---

## Project Structure

```text
AERX-WATER/
├── index.html                  # Landing Page (brand, overview, specs)
├── login.html                  # Sign In (Email/Password + password reset)
├── register.html               # Operator Registration (pending approval)
├── pending.html                # Live Approval / Rejected / Disabled screen
├── dashboard.html              # Approved Operator Portal (sidebar views)
├── admin.html                  # Admin Console (+ Users, Settings, Devices, Audit)
├── assets/
│   ├── css/
│   │   ├── style.css           # Design tokens, landing & auth styles
│   │   ├── dashboard.css       # Portal layout, gauges, relays, modals
│   │   └── responsive.css      # Tablet & mobile breakpoints
│   ├── js/
│   │   ├── firebase-config.js  # Firebase SDK v10 ESM loader & mode selector
│   │   ├── firebase-env.example.js
│   │   ├── utils.js            # Formatting, SHA-256 PIN hash, CSV, toasts
│   │   ├── auth.js             # Auth, role guards, pending approval watcher
│   │   ├── database.js         # Real-time RTDB listeners & ACK commands
│   │   ├── monitoring.js       # DS18B20 gauge, FSM visualizer & Chart.js
│   │   ├── controls.js         # 3-relay control, PIN modal, E-Stop
│   │   ├── settings.js         # Admin configuration validation & sync
│   │   ├── dashboard.js        # Shared portal controller
│   │   ├── admin.js            # User approval, devices & audit log
│   │   ├── simulator.js        # Explicit opt-in local preview simulator
│   │   └── landing.js          # Atmospheric canvas & landing interactions
│   └── images/
│       ├── aerx-logo.svg
│       └── aerx-favicon.svg
├── esp32/
│   ├── aerx_water.ino          # Complete non-blocking ESP32 firmware
│   └── README.md               # Wiring diagram, relay polarity & flashing guide
├── firebase/
│   ├── database.rules.json     # Production Realtime Database security rules
│   ├── database-schema.json    # Initial RTDB structure for import
│   └── provision_admin.py      # Trusted Admin & ESP32 custom-claim script
├── vercel.json                 # Security headers & clean URL rewrites
└── README.md
```

---

## Step 1 — Create Firebase Project (Free Spark Plan)

1. Open [Firebase Console](https://console.firebase.google.com/) and create a project (e.g. `aerx-water`).
2. **Authentication → Sign-in method:** Enable **Email/Password**. (Keep Anonymous disabled.)
3. **Build → Realtime Database:** Click **Create Database** (choose your region, start in **Locked mode**).
4. **Realtime Database → Rules:** Paste the full contents of [`firebase/database.rules.json`](./firebase/database.rules.json) and click **Publish**.
5. **Realtime Database → Data:** Optionally click **⋮ → Import JSON** and upload [`firebase/database-schema.json`](./firebase/database-schema.json).
6. **Project Settings → General → Your apps → Web app (`</>`)**: Copy your public `firebaseConfig` values.

---

## Step 2 — Configure Frontend Firebase Credentials

Either:
- **Option A:** Copy `assets/js/firebase-env.example.js` to `assets/js/env-config.js` and fill in your Firebase Web App config values, **OR**
- **Option B:** Edit `DEFAULT_CONFIG` directly in `assets/js/firebase-config.js`.

> Public Firebase client config is safe to serve in the browser. Security is enforced strictly by Firebase Auth custom claims and `firebase/database.rules.json`.

---

## Step 3 — Provision Initial Admin & ESP32 Device Accounts

Admin authorization uses the Firebase custom claim `admin: true`, and ESP32 uses `deviceId: "aerx_001"` — **never** trust a frontend-only role flag or put a service-account private key inside the website or firmware.

1. In **Firebase Console → Authentication → Users**, create:
   - Your admin account (e.g. `admin@yourdomain.com`)
   - A dedicated ESP32 device account (e.g. `esp32-aerx001@yourdomain.com`)
2. In **Project Settings → Service Accounts → Generate new private key**, download the JSON key to a **private local folder outside the repo**.
3. Run locally:
   ```powershell
   pip install firebase-admin
   $env:GOOGLE_APPLICATION_CREDENTIALS = "C:\private\service-account.json"

   # Grant Admin custom claim & write profile
   python firebase/provision_admin.py --mode admin --email admin@yourdomain.com --database-url https://YOUR_PROJECT-default-rtdb.firebaseio.com

   # Grant scoped Device claim for ESP32
   python firebase/provision_admin.py --mode device --email esp32-aerx001@yourdomain.com --device-id aerx_001
   ```
4. Delete or securely store your downloaded service account JSON. Never commit it to Git.

---

## Step 4 — Test Security Rules (Optional Emulator Suite)

If you have Node.js and Firebase CLI installed:
```bash
npm install -g firebase-tools
firebase init emulators   # select Authentication + Realtime Database
firebase emulators:start
```
Verify:
- Unauthenticated reads/writes are denied.
- Pending/rejected users cannot read `devices/aerx_001/*` or write commands.
- Normal users cannot write `devices/aerx_001/config` or modify `users/{uid}/role` or `status`.
- ESP32 device token can write `telemetry`, `status`, `commandAcks`, `history`, and `alerts`, but cannot modify `users` or `config`.

---

## Step 5 — Flash ESP32 Hardware

Follow [`esp32/README.md`](./esp32/README.md) for the exact GPIO wiring diagram, 4.7KΩ pull-up resistor, relay polarity check (`RELAY_ACTIVE_LOW`), Arduino IDE libraries, and flashing [`esp32/aerx_water.ino`](./esp32/aerx_water.ino).

Default manual compressor PIN configured in ESP32 firmware: **`2027`** (hashed as `SHA-256("AERX:<PIN>:MANUAL")` before transmission; never stored in plaintext in Firebase).

---

## Step 6 — Deploy to Vercel (Free Hobby Plan)

1. Push this folder to a GitHub/GitLab/Bitbucket repository.
2. Open [vercel.com](https://vercel.com/) → **Add New Project** → import the repository.
3. Settings:
   - **Framework Preset:** `Other`
   - **Build Command:** *(leave empty)*
   - **Output Directory:** `.`
4. Click **Deploy**. Clean URLs and security headers are applied automatically via [`vercel.json`](./vercel.json).
5. In **Firebase Console → Authentication → Settings → Authorized domains**, add your `*.vercel.app` domain (and later your custom domain).

---

## Local Preview & Opt-In Simulator Mode

To run locally with Python:
```powershell
python -m http.server 8080
```
Open `http://localhost:8080`. Before Firebase credentials are configured, `login.html` displays an honest **Setup Required** notice with an explicit opt-in **Launch Local Simulator Preview** button so you can interactively test:
- 4-state compressor FSM & countdown timers
- Manual Compressor PIN (`2027`) hardware verification & Exit Manual mode
- Water Pump timeout & Fan controls with ACK latency
- Sensor fault injection (`-127°C` auto-shutdown + alert)
- ESP32 offline/reconnect behavior
- Emergency Stop & reset
- Admin user approval/rejection/disable flows & audit logs

---

## Testing Checklist

- [ ] Landing page responsive on desktop & mobile
- [ ] User registration creates pending request (blocked from controls)
- [ ] Admin login redirects to `admin.html`
- [ ] Approving pending user immediately unlocks `dashboard.html`
- [ ] Rejecting / disabling user locks them out
- [ ] Live temperature gauge & Chart.js update in real time
- [ ] Threshold hit starts cooling cycle, ON timer, drain rest timer, restart eval
- [ ] Manual compressor rejects wrong PIN & unlocks with `2027`
- [ ] Water pump stops automatically at `pumpTimeout`
- [ ] Sensor failure stops compressor and raises critical alert
- [ ] Emergency stop cuts all 3 relays and blocks restart until cleared
- [ ] CSV exports work for Temperature Analytics and Cycle History
- [ ] Deployed on Vercel with authorized Firebase domain
