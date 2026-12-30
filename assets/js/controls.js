/* ============================================================================
   AERX WATER — Three-Relay Control & PIN Verification Module
   IMPORTANT:
   - Never marks a relay ON until ESP32 confirms the physical output state.
   - Manual Compressor Control requires PIN verification (sent as salted
     SHA-256 hash — plaintext PIN is never stored in Firebase DB).
   - Hardware enforces min-OFF time, max manual duration & sensor fault lock.
   ============================================================================ */

import { sendDeviceCommand } from './database.js';
import {
  formatCountdown,
  hashManualPin,
  showToast,
  playSoftAlertTone,
} from './utils.js';

let currentSession = null;
let latestStatus = {};
let latestConfig = {};
let latestAcks = {};
let pendingCommands = {}; // { channel: { cmdId, action, sentAt } }
let verifiedPinHash = null; // In-memory only for active manual session (cleared on exit/logout)
let pinModalCallback = null;

function setAckBanner(elId, state, text) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.className = `ack-status ${state}`;
  el.textContent = text;
}

function updateRelayCardVisual(cardId, isOn, badgeId, onLabel = 'ON', offLabel = 'OFF') {
  const card = document.getElementById(cardId);
  if (card) card.classList.toggle('is-on', Boolean(isOn));
  const badge = document.getElementById(badgeId);
  if (badge) {
    badge.className = `badge ${isOn ? 'badge-green' : 'badge-red'}`;
    badge.innerHTML = `<span class="badge-dot${isOn ? ' pulse' : ''}"></span>${isOn ? onLabel : offLabel}`;
  }
}

export function renderControlsUI(status = {}, config = {}, acks = {}) {
  latestStatus = status;
  latestConfig = config;
  latestAcks = acks;

  const isOnline = Boolean(status.online);
  const isEstop = Boolean(status.emergencyStopped);
  const isSensorErr = Boolean(status.sensorError);
  const mode = String(status.operatingMode || 'AUTO').toUpperCase();
  const minOff = Number(status.minOffRemainingSeconds) || 0;
  const pumpRem = Number(status.pumpRemainingSeconds) || 0;

  // Relay 1 — Compressor
  updateRelayCardVisual('relay-card-compressor', status.compressor, 'ctrl-comp-badge');
  const compModeEl = document.getElementById('ctrl-comp-mode');
  if (compModeEl) {
    compModeEl.textContent = mode;
    compModeEl.style.color = mode === 'MANUAL' ? 'var(--status-orange)' : 'var(--cyan)';
  }
  const compLockEl = document.getElementById('ctrl-comp-minoff');
  if (compLockEl) {
    compLockEl.textContent = minOff > 0 ? `${minOff}s LOCK` : 'READY';
    compLockEl.style.color = minOff > 0 ? 'var(--status-orange)' : 'var(--status-green)';
  }
  const compMaxEl = document.getElementById('ctrl-comp-maxrun');
  if (compMaxEl) {
    compMaxEl.textContent = `${config.maxManualCompressorDuration || 600}s`;
  }

  const manualUnlockedBox = document.getElementById('manual-comp-unlocked');
  const manualLockedBox = document.getElementById('manual-comp-locked');
  const isUnlocked = Boolean(verifiedPinHash) || mode === 'MANUAL';
  if (manualUnlockedBox && manualLockedBox) {
    manualUnlockedBox.classList.toggle('hidden', !isUnlocked);
    manualLockedBox.classList.toggle('hidden', isUnlocked);
  }
  const compOnBtn = document.getElementById('btn-comp-on');
  const compOffBtn = document.getElementById('btn-comp-off');
  if (compOnBtn) compOnBtn.disabled = !isOnline || isEstop || isSensorErr || minOff > 0 || !verifiedPinHash;
  if (compOffBtn) compOffBtn.disabled = !isOnline || !verifiedPinHash;

  const compCard = document.getElementById('relay-card-compressor');
  if (compCard) compCard.classList.toggle('is-locked', !verifiedPinHash && mode !== 'MANUAL');

  // Relay 2 — Water Pump
  updateRelayCardVisual('relay-card-pump', status.pump, 'ctrl-pump-badge');
  const pumpRemEl = document.getElementById('ctrl-pump-remaining');
  if (pumpRemEl) {
    pumpRemEl.textContent = status.pump ? formatCountdown(pumpRem) : `${config.pumpTimeout || 180}s max`;
    pumpRemEl.style.color = status.pump ? 'var(--status-blue)' : 'var(--text-secondary)';
  }
  const pumpOnBtn = document.getElementById('btn-pump-on');
  const pumpOffBtn = document.getElementById('btn-pump-off');
  if (pumpOnBtn) pumpOnBtn.disabled = !isOnline || isEstop;
  if (pumpOffBtn) pumpOffBtn.disabled = !isOnline;

  // Relay 3 — 12V Cooling Fan
  updateRelayCardVisual('relay-card-fan', status.fan, 'ctrl-fan-badge');
  const fanOnBtn = document.getElementById('btn-fan-on');
  const fanOffBtn = document.getElementById('btn-fan-off');
  if (fanOnBtn) fanOnBtn.disabled = !isOnline || isEstop;
  if (fanOffBtn) fanOffBtn.disabled = !isOnline;

  // Emergency Stop bar
  const estopBtn = document.getElementById('btn-emergency-stop');
  const estopResetBtn = document.getElementById('btn-emergency-reset');
  const estopText = document.getElementById('estop-status-text');
  if (estopBtn && estopResetBtn && estopText) {
    if (isEstop) {
      estopBtn.classList.add('hidden');
      estopResetBtn.classList.remove('hidden');
      estopText.textContent = 'EMERGENCY STOP ENGAGED — All three relay outputs are de-energized.';
    } else {
      estopBtn.classList.remove('hidden');
      estopResetBtn.classList.add('hidden');
      estopText.textContent = 'Immediately cuts power to Compressor, Water Pump, and Cooling Fan relays on the ESP32.';
    }
  }

  // Reconcile pending commands against ESP32 acknowledgements
  ['compressor', 'pump', 'fan', 'emergencyStop'].forEach((ch) => {
    const ack = acks[ch];
    const pending = pendingCommands[ch];
    const bannerId = `ack-${ch}`;

    if (pending && ack && ack.cmdId === pending.cmdId) {
      delete pendingCommands[ch];
      if (ack.status === 'accepted') {
        setAckBanner(bannerId, 'acked', `ESP32 Confirmed: ${ack.reason || 'Executed'}`);
        showToast('Hardware Confirmed', `${ch.toUpperCase()}: ${ack.reason || 'Command executed'}`, 'success');
      } else {
        setAckBanner(bannerId, 'rejected', `Rejected by ESP32: ${ack.reason || 'Safety lock'}`);
        showToast('Command Rejected', ack.reason || 'Blocked by ESP32 safety logic.', 'error');
        playSoftAlertTone('warning');
        if (ch === 'compressor' && String(ack.reason || '').toLowerCase().includes('pin')) {
          verifiedPinHash = null;
        }
      }
    } else if (pending) {
      const age = Date.now() - pending.sentAt;
      if (!isOnline || age > 12000) {
        setAckBanner(bannerId, 'rejected', 'No ESP32 acknowledgement (device offline or timed out).');
      } else {
        setAckBanner(bannerId, 'pending', `Awaiting ESP32 confirmation for ${pending.action}...`);
      }
    } else if (ack && ack.executedAt) {
      setAckBanner(
        bannerId,
        ack.status === 'accepted' ? 'acked' : 'rejected',
        `Last ACK: ${ack.reason || ack.status}`
      );
    } else {
      setAckBanner(bannerId, '', 'Ready — awaiting command.');
    }
  });
}

async function dispatchCommand(channel, action, extras = {}) {
  if (!latestStatus.online) {
    showToast('Device Offline', 'ESP32 is offline. Commands cannot be confirmed right now.', 'error');
    return null;
  }
  try {
    const cmdId = await sendDeviceCommand(channel, action, currentSession, extras);
    pendingCommands[channel] = { cmdId, action, sentAt: Date.now() };
    setAckBanner(`ack-${channel}`, 'pending', `Sent ${action} (${cmdId.slice(-6)}) — waiting for ESP32 ACK...`);
    return cmdId;
  } catch (err) {
    console.error(`[Controls] Command ${channel}:${action} failed:`, err);
    showToast('Permission or Network Error', err?.message || 'Could not publish command.', 'error');
    return null;
  }
}

export function openPinModal(onVerified) {
  pinModalCallback = onVerified || null;
  const overlay = document.getElementById('pin-modal');
  const input = document.getElementById('pin-input');
  const err = document.getElementById('pin-error');
  if (!overlay || !input) return;
  input.value = '';
  if (err) {
    err.textContent = '';
    err.classList.remove('visible');
  }
  overlay.classList.add('open');
  setTimeout(() => input.focus(), 120);
}

function closePinModal() {
  const overlay = document.getElementById('pin-modal');
  if (overlay) overlay.classList.remove('open');
  pinModalCallback = null;
}

export function initControls(session) {
  currentSession = session;

  // Manual Compressor Unlock Button -> opens PIN modal
  const unlockBtn = document.getElementById('btn-unlock-manual-comp');
  if (unlockBtn) {
    unlockBtn.addEventListener('click', () => {
      if (!latestStatus.online) {
        showToast('Device Offline', 'Cannot verify PIN while ESP32 is offline.', 'error');
        return;
      }
      openPinModal(async (pinHash) => {
        verifiedPinHash = pinHash;
        showToast('PIN Sent to Hardware', 'Requesting ESP32 verification for Manual Compressor Control.', 'info');
        await dispatchCommand('compressor', 'VERIFY_PIN', { pinHash });
        renderControlsUI(latestStatus, latestConfig, latestAcks);
      });
    });
  }

  // PIN modal form
  const pinForm = document.getElementById('pin-form');
  if (pinForm) {
    pinForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = document.getElementById('pin-input');
      const err = document.getElementById('pin-error');
      const pin = (input?.value || '').trim();
      if (!/^\d{4,8}$/.test(pin)) {
        if (err) {
          err.textContent = 'Enter a valid numeric PIN (4–8 digits).';
          err.classList.add('visible');
        }
        return;
      }
      const pinHash = await hashManualPin(pin);
      const cb = pinModalCallback;
      closePinModal();
      if (cb) await cb(pinHash);
    });
  }

  document.querySelectorAll('[data-close-pin]').forEach((el) => {
    el.addEventListener('click', closePinModal);
  });

  // Compressor ON / OFF / Exit Manual
  const compOn = document.getElementById('btn-comp-on');
  const compOff = document.getElementById('btn-comp-off');
  const exitManual = document.getElementById('btn-exit-manual');

  if (compOn) {
    compOn.addEventListener('click', () => {
      if (!verifiedPinHash) {
        openPinModal(async (pinHash) => {
          verifiedPinHash = pinHash;
          await dispatchCommand('compressor', 'ON', { pinHash });
        });
        return;
      }
      dispatchCommand('compressor', 'ON', { pinHash: verifiedPinHash });
    });
  }
  if (compOff) {
    compOff.addEventListener('click', () => {
      if (!verifiedPinHash) {
        openPinModal(async (pinHash) => {
          verifiedPinHash = pinHash;
          await dispatchCommand('compressor', 'OFF', { pinHash });
        });
        return;
      }
      dispatchCommand('compressor', 'OFF', { pinHash: verifiedPinHash });
    });
  }
  if (exitManual) {
    exitManual.addEventListener('click', async () => {
      const hashToSend = verifiedPinHash || (await hashManualPin('0000'));
      if (!verifiedPinHash) {
        openPinModal(async (pinHash) => {
          await dispatchCommand('compressor', 'EXIT_MANUAL', { pinHash });
          verifiedPinHash = null;
          renderControlsUI(latestStatus, latestConfig, latestAcks);
        });
        return;
      }
      await dispatchCommand('compressor', 'EXIT_MANUAL', { pinHash: hashToSend });
      verifiedPinHash = null;
      renderControlsUI(latestStatus, latestConfig, latestAcks);
    });
  }

  // Relay 2 — Water Pump (manual only + safety timeout)
  document.getElementById('btn-pump-on')?.addEventListener('click', () => dispatchCommand('pump', 'ON'));
  document.getElementById('btn-pump-off')?.addEventListener('click', () => dispatchCommand('pump', 'OFF'));

  // Relay 3 — 12V Cooling Fan (manual only)
  document.getElementById('btn-fan-on')?.addEventListener('click', () => dispatchCommand('fan', 'ON'));
  document.getElementById('btn-fan-off')?.addEventListener('click', () => dispatchCommand('fan', 'OFF'));

  // Buzzer Test
  document.getElementById('btn-buzzer-test')?.addEventListener('click', () => {
    dispatchCommand('buzzerTest', 'CHIME');
    playSoftAlertTone('info');
  });

  // Emergency Stop
  document.getElementById('btn-emergency-stop')?.addEventListener('click', () => {
    verifiedPinHash = null;
    dispatchCommand('emergencyStop', 'STOP');
    playSoftAlertTone('critical');
  });
  document.getElementById('btn-emergency-reset')?.addEventListener('click', () => {
    dispatchCommand('emergencyStop', 'RESET');
  });
}
