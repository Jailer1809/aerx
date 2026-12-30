/* ============================================================================
   AERX WATER — Admin System Settings Module
   Validates every parameter before writing to Firebase RTDB (mirroring
   database.rules.json bounds) and shows live sync status with ESP32.
   ============================================================================ */

import { updateDeviceConfig } from './database.js';
import { formatTimestamp, showToast } from './utils.js';

let settingsDirty = false;
let initialized = false;

export function populateSettingsForm(config = {}) {
  const form = document.getElementById('settings-form');
  if (!form || settingsDirty) return;

  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el && val !== undefined && val !== null) el.value = val;
  };
  const setChk = (id, val) => {
    const el = document.getElementById(id);
    if (el && val !== undefined) el.checked = Boolean(val);
  };

  setVal('cfg-threshold', config.temperatureThreshold ?? -20);
  setVal('cfg-on-duration', config.compressorOnDuration ?? 300);
  setVal('cfg-off-duration', config.compressorOffDuration ?? 120);
  setVal('cfg-min-off', config.minimumCompressorOffTime ?? 60);
  setVal('cfg-pump-timeout', config.pumpTimeout ?? 180);
  setVal('cfg-manual-max', config.maxManualCompressorDuration ?? 600);
  setVal('cfg-mode', config.operatingMode || 'AUTO');

  setChk('cfg-buzzer-enabled', config.buzzerEnabled !== false);
  setChk('cfg-buzzer-threshold', config.buzzerAlertThreshold !== false);
  setChk('cfg-buzzer-cycle', config.buzzerAlertCycle !== false);
  setChk('cfg-buzzer-fault', config.buzzerAlertFault !== false);

  const metaEl = document.getElementById('settings-sync-meta');
  if (metaEl) {
    metaEl.textContent = config.updatedAt
      ? `Last synced: ${formatTimestamp(config.updatedAt)} by ${config.updatedBy || 'admin'}`
      : 'Default configuration loaded';
  }
}

export function initSettingsForm(session) {
  if (initialized) return;
  const form = document.getElementById('settings-form');
  if (!form) return;
  initialized = true;

  form.querySelectorAll('input, select').forEach((el) => {
    el.addEventListener('change', () => { settingsDirty = true; });
    el.addEventListener('input', () => { settingsDirty = true; });
  });

  const errorEl = document.getElementById('settings-error');
  const saveBtn = document.getElementById('settings-save-btn');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (errorEl) errorEl.classList.remove('visible');

    const threshold = Number(document.getElementById('cfg-threshold').value);
    const onDur = Number(document.getElementById('cfg-on-duration').value);
    const offDur = Number(document.getElementById('cfg-off-duration').value);
    const minOff = Number(document.getElementById('cfg-min-off').value);
    const pumpTimeout = Number(document.getElementById('cfg-pump-timeout').value);
    const manualMax = Number(document.getElementById('cfg-manual-max').value);
    const operatingMode = document.getElementById('cfg-mode').value;

    const fail = (msg) => {
      if (errorEl) {
        errorEl.textContent = msg;
        errorEl.classList.add('visible');
      }
      showToast('Validation Error', msg, 'warning');
    };

    if (Number.isNaN(threshold) || threshold < -50 || threshold > 50) {
      return fail('Temperature threshold must be between -50°C and +50°C.');
    }
    if (Number.isNaN(onDur) || onDur < 30 || onDur > 7200) {
      return fail('Compressor ON duration must be between 30s and 7200s (2 hours).');
    }
    if (Number.isNaN(offDur) || offDur < 30 || offDur > 7200) {
      return fail('Compressor OFF / drain duration must be between 30s and 7200s.');
    }
    if (Number.isNaN(minOff) || minOff < 30 || minOff > 3600) {
      return fail('Minimum compressor OFF time must be between 30s and 3600s.');
    }
    if (Number.isNaN(pumpTimeout) || pumpTimeout < 10 || pumpTimeout > 3600) {
      return fail('Water pump safety timeout must be between 10s and 3600s.');
    }
    if (Number.isNaN(manualMax) || manualMax < 30 || manualMax > 3600) {
      return fail('Max manual compressor duration must be between 30s and 3600s.');
    }
    if (offDur < minOff) {
      return fail('Drain / rest duration should be greater than or equal to minimum compressor OFF time.');
    }

    const payload = {
      temperatureThreshold: Number(threshold.toFixed(1)),
      compressorOnDuration: Math.round(onDur),
      compressorOffDuration: Math.round(offDur),
      minimumCompressorOffTime: Math.round(minOff),
      pumpTimeout: Math.round(pumpTimeout),
      maxManualCompressorDuration: Math.round(manualMax),
      operatingMode: operatingMode === 'MANUAL' ? 'MANUAL' : 'AUTO',
      buzzerEnabled: Boolean(document.getElementById('cfg-buzzer-enabled').checked),
      buzzerAlertThreshold: Boolean(document.getElementById('cfg-buzzer-threshold').checked),
      buzzerAlertCycle: Boolean(document.getElementById('cfg-buzzer-cycle').checked),
      buzzerAlertFault: Boolean(document.getElementById('cfg-buzzer-fault').checked),
    };

    saveBtn.disabled = true;
    saveBtn.textContent = 'Synchronizing...';
    try {
      await updateDeviceConfig(payload, session);
      settingsDirty = false;
      showToast('Configuration Saved', 'Updated parameters pushed to Firebase for ESP32 sync.', 'success');
    } catch (err) {
      fail(err?.message || 'Failed to update configuration. Admin privileges required.');
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save & Sync to ESP32';
    }
  });
}
