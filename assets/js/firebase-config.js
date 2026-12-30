/* ============================================================================
   AERX WATER — Firebase Client Configuration & Mode Selector
   ----------------------------------------------------------------------------
   IMPORTANT:
   1. Paste your Firebase Web App PUBLIC config below (from Firebase Console
      -> Project Settings -> General -> Your Apps -> Web App), OR create
      `assets/js/env-config.js` setting `window.__AERX_FIREBASE_CONFIG__`.
   2. Public Firebase client config identifies your project; security is
      enforced strictly by Firebase Authentication & `firebase/database.rules.json`.
   3. NEVER put service account private keys or database secrets here.
   ============================================================================ */

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { getDatabase } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js';

const DEFAULT_CONFIG = {
  apiKey: 'AIzaSyC4TYWA-j7H-hIjTG50wxiOgCVlyzvk0hU',
  authDomain: 'aerx-b535c.firebaseapp.com',
  databaseURL: 'https://aerx-b535c-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: 'aerx-b535c',
  storageBucket: 'aerx-b535c.firebasestorage.app',
  messagingSenderId: '390190311857',
  appId: '1:390190311857:web:9e557cf33374fe2b20b590',
};

// Optional runtime override (loaded via env-config.js on Vercel or locally)
const runtimeOverride = (typeof window !== 'undefined' && window.__AERX_FIREBASE_CONFIG__) || null;

export const firebaseConfig = {
  ...DEFAULT_CONFIG,
  ...(runtimeOverride || {}),
};

export const DEVICE_ID =
  (typeof window !== 'undefined' && window.__AERX_DEVICE_ID__) || 'aerx_001';

export const SIM_MODE_STORAGE_KEY = 'aerx_explicit_simulator_mode';

export function isFirebaseConfigured() {
  return Boolean(
    firebaseConfig.apiKey &&
      firebaseConfig.databaseURL &&
      firebaseConfig.projectId &&
      !String(firebaseConfig.apiKey).startsWith('REPLACE_WITH_') &&
      !String(firebaseConfig.databaseURL).includes('REPLACE_WITH_') &&
      !String(firebaseConfig.projectId).startsWith('REPLACE_WITH_')
  );
}

export function isSimulatorModeActive() {
  try {
    return localStorage.getItem(SIM_MODE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setSimulatorMode(enabled) {
  try {
    if (enabled) {
      localStorage.setItem(SIM_MODE_STORAGE_KEY, 'true');
    } else {
      localStorage.removeItem(SIM_MODE_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function getActiveRuntimeMode() {
  if (isFirebaseConfigured() && !isSimulatorModeActive()) return 'firebase';
  if (isSimulatorModeActive()) return 'simulator';
  return 'unconfigured';
}

let _app = null;
let _auth = null;
let _db = null;

export function getFirebaseServices() {
  if (!isFirebaseConfigured()) {
    throw new Error(
      'Firebase is not configured yet. Update assets/js/firebase-config.js or provide env-config.js.'
    );
  }
  if (!_app) {
    _app = initializeApp(firebaseConfig);
    _auth = getAuth(_app);
    _db = getDatabase(_app);
  }
  return { app: _app, auth: _auth, db: _db };
}
