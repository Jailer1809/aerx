/* ============================================================================
   AERX WATER — Realtime Database Unified Data Repository
   Delegates directly to Firebase RTDB in production mode, or to the explicit
   opt-in Local Simulator ONLY when Simulator Mode is enabled.
   ============================================================================ */

import {
  ref,
  onValue,
  set,
  update,
  push,
  query,
  limitToLast,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js';
import {
  DEVICE_ID,
  getActiveRuntimeMode,
  getFirebaseServices,
} from './firebase-config.js';
import { Simulator } from './simulator.js';
import { generateCommandId } from './utils.js';

const DEVICE_ROOT = `devices/${DEVICE_ID}`;
const COMMAND_TTL_MS = 30000; // ESP32 rejects commands older than 30s

function useSim() {
  return getActiveRuntimeMode() === 'simulator';
}

export function subscribeTelemetry(cb) {
  if (useSim()) return Simulator.subscribe('telemetry', cb);
  const { db } = getFirebaseServices();
  return onValue(ref(db, `${DEVICE_ROOT}/telemetry`), (s) => cb(s.val() || {}));
}

export function subscribeStatus(cb) {
  if (useSim()) return Simulator.subscribe('status', cb);
  const { db } = getFirebaseServices();
  return onValue(ref(db, `${DEVICE_ROOT}/status`), (s) => cb(s.val() || {}));
}

export function subscribeConfig(cb) {
  if (useSim()) return Simulator.subscribe('config', cb);
  const { db } = getFirebaseServices();
  return onValue(ref(db, `${DEVICE_ROOT}/config`), (s) => cb(s.val() || {}));
}

export function subscribeCommandAcks(cb) {
  if (useSim()) return Simulator.subscribe('commandAcks', cb);
  const { db } = getFirebaseServices();
  return onValue(ref(db, `${DEVICE_ROOT}/commandAcks`), (s) => cb(s.val() || {}));
}

export function subscribeTemperatureHistory(cb, limit = 150) {
  if (useSim()) return Simulator.subscribe('history.temperature', cb);
  const { db } = getFirebaseServices();
  const q = query(ref(db, `${DEVICE_ROOT}/history/temperature`), limitToLast(limit));
  return onValue(q, (s) => cb(s.val() || {}));
}

export function subscribeCycleHistory(cb, limit = 100) {
  if (useSim()) return Simulator.subscribe('history.cycles', cb);
  const { db } = getFirebaseServices();
  const q = query(ref(db, `${DEVICE_ROOT}/history/cycles`), limitToLast(limit));
  return onValue(q, (s) => cb(s.val() || {}));
}

export function subscribeAlerts(cb, limit = 100) {
  if (useSim()) return Simulator.subscribe('alerts', cb);
  const { db } = getFirebaseServices();
  const q = query(ref(db, `${DEVICE_ROOT}/alerts`), limitToLast(limit));
  return onValue(q, (s) => cb(s.val() || {}));
}

export function subscribeUsers(cb) {
  if (useSim()) return Simulator.subscribe('users', cb);
  const { db } = getFirebaseServices();
  return onValue(ref(db, 'users'), (s) => cb(s.val() || {}));
}

export function subscribeRegistrations(cb) {
  if (useSim()) return Simulator.subscribe('registrations', cb);
  const { db } = getFirebaseServices();
  return onValue(ref(db, 'registrations'), (s) => cb(s.val() || {}));
}

export function subscribeAuditLogs(cb, limit = 100) {
  if (useSim()) return Simulator.subscribe('auditLogs', cb);
  const { db } = getFirebaseServices();
  const q = query(ref(db, 'auditLogs'), limitToLast(limit));
  return onValue(q, (s) => cb(s.val() || {}));
}

/**
 * Publishes an authenticated, timestamped, unique command for ESP32.
 * Returns the cmdId so the UI can track ACK status WITHOUT assuming the
 * physical relay has changed state yet.
 */
export async function sendDeviceCommand(channel, action, actor, extras = {}) {
  const cmdId = generateCommandId(channel);
  const nowMs = Date.now();
  const payload = {
    cmdId,
    action,
    requestedBy: actor?.uid || 'unknown',
    requestedByEmail: actor?.email || '',
    requestedAt: useSim() ? nowMs : serverTimestamp(),
    expiresAt: nowMs + COMMAND_TTL_MS,
    ...extras,
  };

  if (useSim()) {
    await Simulator.sendCommand(channel, payload, actor);
    return cmdId;
  }

  const { db } = getFirebaseServices();
  await set(ref(db, `${DEVICE_ROOT}/commands/${channel}`), payload);
  return cmdId;
}

export async function updateDeviceConfig(configPatch, actor) {
  if (useSim()) {
    return Simulator.updateConfig(configPatch, actor);
  }
  const { db } = getFirebaseServices();
  const payload = {
    ...configPatch,
    updatedAt: serverTimestamp(),
    updatedBy: actor?.email || actor?.uid || 'admin',
  };
  await update(ref(db, `${DEVICE_ROOT}/config`), payload);
  await writeAuditLog(
    actor,
    'CONFIG_UPDATE',
    `${DEVICE_ID}/config`,
    `Threshold ${configPatch.temperatureThreshold}°C, ON ${configPatch.compressorOnDuration}s, OFF ${configPatch.compressorOffDuration}s`
  );
}

export async function acknowledgeAlert(alertId, actor) {
  if (useSim()) {
    return Simulator.acknowledgeAlert(alertId, actor);
  }
  const { db } = getFirebaseServices();
  await update(ref(db, `${DEVICE_ROOT}/alerts/${alertId}`), {
    acknowledged: true,
    acknowledgedBy: actor?.email || actor?.uid || 'operator',
    acknowledgedAt: serverTimestamp(),
  });
}

export async function approveUserRegistration(uid, regRecord, actor) {
  if (useSim()) {
    return Simulator.approveRegistration(uid, actor);
  }
  const { db } = getFirebaseServices();
  const updates = {};
  updates[`registrations/${uid}/status`] = 'approved';
  updates[`registrations/${uid}/reviewedAt`] = serverTimestamp();
  updates[`registrations/${uid}/reviewedBy`] = actor.uid;
  updates[`users/${uid}`] = {
    uid,
    name: regRecord.name || 'Operator',
    email: regRecord.email,
    status: 'approved',
    role: 'user',
    createdAt: regRecord.createdAt || serverTimestamp(),
    approvedAt: serverTimestamp(),
    approvedBy: actor.uid,
  };
  await update(ref(db), updates);
  await writeAuditLog(actor, 'USER_APPROVED', regRecord.email, `Approved UID ${uid}`);
}

export async function rejectUserRegistration(uid, regRecord, actor, note = '') {
  if (useSim()) {
    return Simulator.rejectRegistration(uid, actor, note);
  }
  const { db } = getFirebaseServices();
  const updates = {};
  updates[`registrations/${uid}/status`] = 'rejected';
  updates[`registrations/${uid}/reviewedAt`] = serverTimestamp();
  updates[`registrations/${uid}/reviewedBy`] = actor.uid;
  updates[`registrations/${uid}/note`] = note;
  updates[`users/${uid}`] = {
    uid,
    name: regRecord.name || 'Operator',
    email: regRecord.email,
    status: 'rejected',
    role: 'user',
    createdAt: regRecord.createdAt || serverTimestamp(),
  };
  await update(ref(db), updates);
  await writeAuditLog(actor, 'USER_REJECTED', regRecord.email, note || 'Rejected by admin');
}

export async function setRegisteredUserStatus(uid, userRecord, status, actor) {
  if (useSim()) {
    return Simulator.setUserStatus(uid, status, actor);
  }
  const { db } = getFirebaseServices();
  await update(ref(db, `users/${uid}`), {
    status,
    updatedAt: serverTimestamp(),
  });
  await writeAuditLog(
    actor,
    status === 'approved' ? 'USER_ENABLED' : 'USER_DISABLED',
    userRecord?.email || uid,
    `Set status to ${status}`
  );
}

export async function writeAuditLog(actor, action, target, details) {
  if (useSim()) return;
  try {
    const { db } = getFirebaseServices();
    await push(ref(db, 'auditLogs'), {
      actorUid: actor?.uid || 'system',
      actorEmail: actor?.email || 'system',
      action,
      target,
      details,
      timestamp: serverTimestamp(),
    });
  } catch (err) {
    console.warn('[Audit] Failed to append log:', err);
  }
}
