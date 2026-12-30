/* ============================================================================
   AERX WATER — Opt-In Local Hardware Simulator Engine
   ----------------------------------------------------------------------------
   ONLY activated when the user explicitly clicks "Launch Local Simulator"
   because Firebase credentials have not been configured yet.
   All live deployments use Firebase Authentication & Realtime Database.
   Mirrors the exact ESP32 state machine, safety locks, and ACK protocol.
   ============================================================================ */

const SIM_STORE_KEY = 'aerx_simulator_state_v1';
const SIM_SESSION_KEY = 'aerx_simulator_session_v1';

// SHA-256("AERX:<MANUAL_PIN>:MANUAL") — matches ESP32 hardware verification format
const SIM_MANUAL_PIN_DIGEST =
  '66d318bb0b4a678049626a0254a4a7d7c3ff84a9182ceffed86205ff7cf7c37a';

const listeners = new Map();
let tickTimer = null;
let state = null;
const processedCmdIds = new Set();

function now() {
  return Date.now();
}

function buildInitialHistory() {
  const t = now();
  const points = {};
  let temp = -14.2;
  let amb = 27.6;
  let hum = 64.0;
  for (let i = 36; i >= 1; i--) {
    const ts = t - i * 45000;
    temp += Math.sin(i * 0.45) * 0.8 - 0.12;
    temp = Math.max(-24.5, Math.min(-8.5, Number(temp.toFixed(2))));
    amb = Math.max(22, Math.min(36, Number((amb + Math.sin(i * 0.25) * 0.25).toFixed(1))));
    hum = Math.max(35, Math.min(92, Number((hum + Math.cos(i * 0.2) * 0.7).toFixed(1))));
    points[`h_${i}`] = {
      temperature: temp,
      ambientTemperature: amb,
      humidity: hum,
      tempDiff: Number((amb - temp).toFixed(2)),
      sensorStatus: 'OK',
      timestamp: ts,
    };
  }
  return points;
}

function createInitialState() {
  const t = now();
  return {
    deviceId: 'aerx_001',
    telemetry: {
      temperature: -18.4,
      ambientTemperature: 28.2,
      humidity: 66.5,
      tempDiff: 46.6,
      dhtStatus: 'OK',
      sensorStatus: 'OK',
      timestamp: t,
    },
    status: {
      compressor: false,
      pump: false,
      fan: true,
      buzzer: false,
      buzzerPattern: 'IDLE',
      operatingMode: 'AUTO',
      cycleState: 'IDLE',
      remainingSeconds: 0,
      phaseTotalSeconds: 0,
      totalCycles: 14,
      lastCycleAt: t - 420000,
      online: true,
      lastHeartbeat: t,
      sensorError: false,
      emergencyStopped: false,
      minOffRemainingSeconds: 0,
      pumpRemainingSeconds: 0,
      firmwareVersion: '1.0.0-SIM',
      wifiRssi: -58,
      uptimeSeconds: 18420,
      activeCommandId: '',
    },
    config: {
      temperatureThreshold: -20.0,
      compressorOnDuration: 300,
      compressorOffDuration: 120,
      minimumCompressorOffTime: 60,
      pumpTimeout: 180,
      maxManualCompressorDuration: 600,
      buzzerEnabled: true,
      buzzerAlertThreshold: true,
      buzzerAlertCycle: true,
      buzzerAlertFault: true,
      operatingMode: 'AUTO',
      updatedAt: t - 3600000,
      updatedBy: 'admin@aerxwater.local',
    },
    commands: {},
    commandAcks: {},
    history: {
      temperature: buildInitialHistory(),
      cycles: {
        cyc_12: {
          cycleNumber: 12,
          startTime: t - 2600000,
          endTime: t - 2300000,
          startTemp: -20.4,
          endTemp: -17.1,
          durationSeconds: 300,
          restDurationSeconds: 120,
          mode: 'AUTO',
          status: 'COMPLETED',
          reason: 'Normal ON/OFF cycle',
        },
        cyc_13: {
          cycleNumber: 13,
          startTime: t - 1500000,
          endTime: t - 1200000,
          startTemp: -20.1,
          endTemp: -16.8,
          durationSeconds: 300,
          restDurationSeconds: 120,
          mode: 'AUTO',
          status: 'COMPLETED',
          reason: 'Normal ON/OFF cycle',
        },
        cyc_14: {
          cycleNumber: 14,
          startTime: t - 720000,
          endTime: t - 420000,
          startTemp: -20.6,
          endTemp: -17.4,
          durationSeconds: 300,
          restDurationSeconds: 120,
          mode: 'AUTO',
          status: 'COMPLETED',
          reason: 'Normal ON/OFF cycle',
        },
      },
    },
    alerts: {
      al_1: {
        type: 'SYSTEM_BOOT',
        severity: 'normal',
        title: 'Simulator Device Online',
        message: 'AERX_001 local hardware simulator is running the 4-state ESP32 control loop.',
        temperature: -18.4,
        timestamp: t - 900000,
        acknowledged: false,
        source: 'SIM_ESP32',
      },
      al_2: {
        type: 'CYCLE_COMPLETE',
        severity: 'info',
        title: 'Cooling Cycle #14 Completed',
        message: 'Compressor stopped cleanly after 5m 0s cooling window. Drain rest completed.',
        temperature: -17.4,
        timestamp: t - 420000,
        acknowledged: false,
        source: 'SIM_ESP32',
      },
    },
    users: {
      sim_admin_01: {
        uid: 'sim_admin_01',
        name: 'AERX Lead Admin',
        email: 'admin@aerxwater.local',
        status: 'approved',
        role: 'admin',
        createdAt: t - 86400000 * 7,
        approvedAt: t - 86400000 * 7,
        approvedBy: 'system',
        lastLoginAt: t,
      },
      sim_user_01: {
        uid: 'sim_user_01',
        name: 'Maya Patel',
        email: 'operator@aerxwater.local',
        status: 'approved',
        role: 'user',
        createdAt: t - 86400000 * 3,
        approvedAt: t - 86400000 * 2,
        approvedBy: 'sim_admin_01',
        lastLoginAt: t - 3600000,
      },
    },
    registrations: {
      sim_pending_01: {
        uid: 'sim_pending_01',
        name: 'Arjun Nair',
        email: 'arjun.nair@aerxwater.local',
        status: 'pending',
        createdAt: t - 5400000,
      },
    },
    auditLogs: {
      aud_1: {
        actorUid: 'sim_admin_01',
        actorEmail: 'admin@aerxwater.local',
        action: 'SYSTEM_INIT',
        target: 'aerx_001',
        details: 'Local simulator workspace initialized (not connected to Firebase).',
        timestamp: t - 900000,
      },
    },
    _simMeta: {
      activeCycleStart: null,
      activeCycleStartTemp: null,
      manualRunRemaining: 0,
      buzzerClearAt: 0,
      sensorFaultInjected: false,
      offlineInjected: false,
      lastHistoryPushAt: t,
    },
  };
}

function loadState() {
  if (state) return state;
  try {
    const raw = localStorage.getItem(SIM_STORE_KEY);
    if (raw) {
      state = JSON.parse(raw);
      return state;
    }
  } catch {
    // ignore corrupt localStorage
  }
  state = createInitialState();
  persistState();
  return state;
}

function persistState() {
  try {
    localStorage.setItem(SIM_STORE_KEY, JSON.stringify(state));
  } catch {
    // ignore quota errors
  }
}

function emit(channel) {
  const set = listeners.get(channel);
  if (!set) return;
  const payload = getSnapshot(channel);
  set.forEach((cb) => {
    try {
      cb(payload);
    } catch (err) {
      console.error('[Simulator] listener error:', err);
    }
  });
}

function getSnapshot(channel) {
  const s = loadState();
  switch (channel) {
    case 'telemetry':
      return { ...s.telemetry };
    case 'status':
      return { ...s.status };
    case 'config':
      return { ...s.config };
    case 'commandAcks':
      return { ...s.commandAcks };
    case 'history.temperature':
      return { ...s.history.temperature };
    case 'history.cycles':
      return { ...s.history.cycles };
    case 'alerts':
      return { ...s.alerts };
    case 'users':
      return { ...s.users };
    case 'registrations':
      return { ...s.registrations };
    case 'auditLogs':
      return { ...s.auditLogs };
    default:
      return null;
  }
}

function addAlert(type, severity, title, message) {
  const s = loadState();
  const id = `al_${now()}_${Math.random().toString(36).slice(2, 5)}`;
  s.alerts[id] = {
    type,
    severity,
    title,
    message,
    temperature: s.telemetry.temperature,
    timestamp: now(),
    acknowledged: false,
    source: 'SIM_ESP32',
  };
  emit('alerts');
}

function addAudit(actor, action, target, details) {
  const s = loadState();
  const id = `aud_${now()}_${Math.random().toString(36).slice(2, 5)}`;
  s.auditLogs[id] = {
    actorUid: actor?.uid || 'system',
    actorEmail: actor?.email || 'system',
    action,
    target,
    details,
    timestamp: now(),
  };
  emit('auditLogs');
}

function triggerBuzzer(pattern, durationMs = 2000) {
  const s = loadState();
  if (!s.config.buzzerEnabled && pattern !== 'EMERGENCY_STOP' && pattern !== 'SENSOR_FAULT') {
    return;
  }
  s.status.buzzer = true;
  s.status.buzzerPattern = pattern;
  s._simMeta.buzzerClearAt = now() + durationMs;
}

function setCompressor(on) {
  const s = loadState();
  if (s.status.compressor && !on) {
    s.status.minOffRemainingSeconds = Number(s.config.minimumCompressorOffTime) || 60;
  }
  s.status.compressor = Boolean(on);
}

function simTick() {
  const s = loadState();
  const t = now();

  // Clear buzzer after short pulse
  if (s.status.buzzer && t >= s._simMeta.buzzerClearAt) {
    s.status.buzzer = false;
    s.status.buzzerPattern = 'IDLE';
  }

  // If offline is simulated, don't push heartbeats
  if (s._simMeta.offlineInjected) {
    s.status.online = false;
    emit('status');
    return;
  }

  s.status.online = true;
  s.status.lastHeartbeat = t;
  s.status.uptimeSeconds += 1;

  // Decrement min-off lock
  if (s.status.minOffRemainingSeconds > 0 && !s.status.compressor) {
    s.status.minOffRemainingSeconds = Math.max(0, s.status.minOffRemainingSeconds - 1);
  }

  // Water pump safety timeout
  if (s.status.pump) {
    if (s.status.pumpRemainingSeconds > 0) {
      s.status.pumpRemainingSeconds = Math.max(0, s.status.pumpRemainingSeconds - 1);
      if (s.status.pumpRemainingSeconds === 0) {
        s.status.pump = false;
        triggerBuzzer('PUMP_TIMEOUT', 1800);
        addAlert(
          'PUMP_TIMEOUT',
          'warning',
          'Water Pump Safety Timeout',
          'Relay 2 auto-stopped after reaching the configured maximum run duration.'
        );
      }
    }
  } else {
    s.status.pumpRemainingSeconds = 0;
  }

  // Sensor reading simulation
  if (s._simMeta.sensorFaultInjected) {
    s.telemetry.sensorStatus = 'DISCONNECTED';
    s.telemetry.temperature = -127;
    s.telemetry.tempDiff = null;
    s.telemetry.timestamp = t;
    if (!s.status.sensorError) {
      s.status.sensorError = true;
      setCompressor(false);
      s.status.cycleState = 'SENSOR_FAULT';
      s.status.remainingSeconds = 0;
      triggerBuzzer('SENSOR_FAULT', 3000);
      addAlert(
        'SENSOR_FAILURE',
        'critical',
        'DS18B20 Sensor Disconnected',
        'Invalid reading (-127°C) detected. Compressor shut down automatically for safety.'
      );
    }
  } else {
    s.telemetry.sensorStatus = 'OK';
    if (s.status.sensorError) {
      s.status.sensorError = false;
      s.status.cycleState = s.status.emergencyStopped ? 'EMERGENCY_STOP' : 'IDLE';
      addAlert('SENSOR_RECOVERED', 'normal', 'DS18B20 Sensor Restored', 'Valid readings resumed.');
    }
    // Realistic thermal drift
    let temp = Number(s.telemetry.temperature);
    if (Number.isNaN(temp) || temp < -55 || temp > 85) temp = -17.5;
    if (s.status.compressor) {
      temp += 0.08 + (Math.random() - 0.5) * 0.06; // warmer/condensing cycle simulation
    } else {
      temp -= 0.14 + (Math.random() - 0.5) * 0.08; // ambient cool drift toward threshold
    }
    temp = Math.max(-28, Math.min(18, Number(temp.toFixed(2))));
    const amb = Math.max(20, Math.min(38, Number(((s.telemetry.ambientTemperature ?? 28.2) + (Math.random() - 0.5) * 0.15).toFixed(1))));
    const hum = Math.max(30, Math.min(95, Number(((s.telemetry.humidity ?? 66.5) + (Math.random() - 0.5) * 0.45).toFixed(1))));
    s.telemetry.temperature = temp;
    s.telemetry.ambientTemperature = amb;
    s.telemetry.humidity = hum;
    s.telemetry.tempDiff = Number((amb - temp).toFixed(1));
    s.telemetry.dhtStatus = 'OK';
    s.telemetry.timestamp = t;
  }

  // Autonomous 4-state compressor FSM
  if (!s.status.sensorError && !s.status.emergencyStopped) {
    if (s.status.operatingMode === 'AUTO') {
      const thresh = Number(s.config.temperatureThreshold);
      if (s.status.cycleState === 'IDLE') {
        if (
          s.telemetry.temperature <= thresh &&
          s.status.minOffRemainingSeconds === 0
        ) {
          if (s.config.buzzerAlertThreshold) triggerBuzzer('THRESHOLD_REACHED', 1800);
          addAlert(
            'THRESHOLD_REACHED',
            'info',
            'Temperature Threshold Reached',
            `DS18B20 hit ${s.telemetry.temperature.toFixed(1)}°C (threshold ${thresh.toFixed(1)}°C). Starting cooling cycle.`
          );
          s.status.cycleState = 'COOLING';
          setCompressor(true);
          s.status.remainingSeconds = Number(s.config.compressorOnDuration) || 300;
          s.status.phaseTotalSeconds = s.status.remainingSeconds;
          s._simMeta.activeCycleStart = t;
          s._simMeta.activeCycleStartTemp = s.telemetry.temperature;
          if (s.config.buzzerAlertCycle) triggerBuzzer('CYCLE_STARTED', 1500);
        }
      } else if (s.status.cycleState === 'COOLING') {
        s.status.remainingSeconds = Math.max(0, s.status.remainingSeconds - 1);
        if (s.status.remainingSeconds === 0) {
          setCompressor(false);
          s.status.cycleState = 'DRAINING_REST';
          s.status.remainingSeconds = Number(s.config.compressorOffDuration) || 120;
          s.status.phaseTotalSeconds = s.status.remainingSeconds;
          s.status.totalCycles += 1;
          s.status.lastCycleAt = t;
          const cycKey = `cyc_${s.status.totalCycles}_${t}`;
          s.history.cycles[cycKey] = {
            cycleNumber: s.status.totalCycles,
            startTime: s._simMeta.activeCycleStart || t - 300000,
            endTime: t,
            startTemp: s._simMeta.activeCycleStartTemp ?? s.telemetry.temperature,
            endTemp: s.telemetry.temperature,
            durationSeconds: Number(s.config.compressorOnDuration) || 300,
            restDurationSeconds: Number(s.config.compressorOffDuration) || 120,
            mode: 'AUTO',
            status: 'COMPLETED',
            reason: 'Cooling duration elapsed; entering drain rest',
          };
          if (s.config.buzzerAlertCycle) triggerBuzzer('CYCLE_COMPLETED', 1600);
          addAlert(
            'CYCLE_COMPLETE',
            'normal',
            `Cycle #${s.status.totalCycles} Completed`,
            'Compressor stopped. Draining/rest countdown active.'
          );
          emit('history.cycles');
        }
      } else if (s.status.cycleState === 'DRAINING_REST') {
        s.status.remainingSeconds = Math.max(0, s.status.remainingSeconds - 1);
        if (s.status.remainingSeconds === 0) {
          s.status.cycleState = 'RESTART_EVAL';
          s.status.phaseTotalSeconds = 0;
        }
      } else if (s.status.cycleState === 'RESTART_EVAL') {
        if (
          s.telemetry.temperature <= thresh &&
          s.status.minOffRemainingSeconds === 0
        ) {
          s.status.cycleState = 'COOLING';
          setCompressor(true);
          s.status.remainingSeconds = Number(s.config.compressorOnDuration) || 300;
          s.status.phaseTotalSeconds = s.status.remainingSeconds;
          s._simMeta.activeCycleStart = t;
          s._simMeta.activeCycleStartTemp = s.telemetry.temperature;
          if (s.config.buzzerAlertCycle) triggerBuzzer('CYCLE_STARTED', 1500);
        } else {
          s.status.cycleState = 'IDLE';
          s.status.remainingSeconds = 0;
        }
      }
    } else if (s.status.operatingMode === 'MANUAL') {
      if (s.status.compressor) {
        s._simMeta.manualRunRemaining = Math.max(0, (s._simMeta.manualRunRemaining || 0) - 1);
        s.status.remainingSeconds = s._simMeta.manualRunRemaining;
        if (s._simMeta.manualRunRemaining === 0) {
          setCompressor(false);
          s.status.cycleState = 'MANUAL';
          triggerBuzzer('CYCLE_STOPPED', 1800);
          addAlert(
            'MANUAL_SAFETY_LIMIT',
            'warning',
            'Manual Compressor Safety Limit',
            'Compressor auto-stopped after reaching max manual run duration.'
          );
        }
      } else {
        s.status.remainingSeconds = 0;
      }
    }
  }

  // Periodic history point (every 10 seconds in simulator)
  if (t - s._simMeta.lastHistoryPushAt >= 10000 && s.telemetry.sensorStatus === 'OK') {
    s._simMeta.lastHistoryPushAt = t;
    const hKey = `h_${t}`;
    s.history.temperature[hKey] = {
      temperature: s.telemetry.temperature,
      ambientTemperature: s.telemetry.ambientTemperature,
      humidity: s.telemetry.humidity,
      tempDiff: s.telemetry.tempDiff,
      sensorStatus: 'OK',
      timestamp: t,
    };
    const keys = Object.keys(s.history.temperature).sort();
    while (keys.length > 120) {
      delete s.history.temperature[keys.shift()];
    }
    emit('history.temperature');
  }

  persistState();
  emit('telemetry');
  emit('status');
}

function ensureLoop() {
  if (!tickTimer) {
    tickTimer = setInterval(simTick, 1000);
  }
}

export const Simulator = {
  getSession() {
    try {
      const raw = localStorage.getItem(SIM_SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  },

  signInAs(role = 'admin', custom = null) {
    const s = loadState();
    let user;
    if (custom) {
      user = custom;
    } else if (role === 'admin') {
      user = s.users.sim_admin_01;
    } else if (role === 'pending') {
      user = {
        uid: 'sim_pending_01',
        name: 'Arjun Nair',
        email: 'arjun.nair@aerxwater.local',
        status: 'pending',
        role: 'user',
      };
    } else {
      user = s.users.sim_user_01;
    }
    localStorage.setItem(SIM_SESSION_KEY, JSON.stringify(user));
    ensureLoop();
    return user;
  },

  signOut() {
    localStorage.removeItem(SIM_SESSION_KEY);
  },

  register(name, email) {
    const s = loadState();
    const uid = `sim_u_${now()}`;
    const rec = {
      uid,
      name,
      email,
      status: 'pending',
      createdAt: now(),
    };
    s.registrations[uid] = rec;
    persistState();
    emit('registrations');
    const session = { uid, name, email, status: 'pending', role: 'user' };
    localStorage.setItem(SIM_SESSION_KEY, JSON.stringify(session));
    return session;
  },

  subscribe(channel, callback) {
    loadState();
    ensureLoop();
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel).add(callback);
    callback(getSnapshot(channel));
    return () => {
      const set = listeners.get(channel);
      if (set) set.delete(callback);
    };
  },

  async sendCommand(channel, payload, actor) {
    const s = loadState();
    const t = now();
    s.commands[channel] = { ...payload };

    // Simulate realistic network + ESP32 validation latency
    setTimeout(() => {
      if (s._simMeta.offlineInjected) {
        // Offline device cannot acknowledge!
        return;
      }
      if (processedCmdIds.has(payload.cmdId)) return;
      processedCmdIds.add(payload.cmdId);
      if (payload.expiresAt && t > payload.expiresAt) {
        s.commandAcks[channel] = {
          cmdId: payload.cmdId,
          status: 'rejected',
          reason: 'Stale command expired before execution',
          actualState: Boolean(s.status[channel]),
          executedAt: now(),
        };
        emit('commandAcks');
        return;
      }

      if (channel === 'emergencyStop') {
        if (payload.action === 'STOP') {
          setCompressor(false);
          s.status.pump = false;
          s.status.fan = false;
          s.status.emergencyStopped = true;
          s.status.cycleState = 'EMERGENCY_STOP';
          s.status.remainingSeconds = 0;
          s.status.operatingMode = 'AUTO';
          triggerBuzzer('EMERGENCY_STOP', 3000);
          addAlert(
            'EMERGENCY_STOP',
            'critical',
            'Emergency Stop Activated',
            `All three relays de-energized by ${actor?.email || 'operator'}. Compressor min-OFF lock engaged.`
          );
          addAudit(actor, 'EMERGENCY_STOP', 'aerx_001', 'Stopped all relays via emergency stop');
          s.commandAcks[channel] = {
            cmdId: payload.cmdId,
            status: 'accepted',
            reason: 'All relays safely turned OFF',
            actualState: true,
            executedAt: now(),
          };
        } else if (payload.action === 'RESET') {
          s.status.emergencyStopped = false;
          s.status.cycleState = s.status.sensorError ? 'SENSOR_FAULT' : 'IDLE';
          addAlert('ESTOP_RESET', 'normal', 'Emergency Stop Cleared', 'System returned to IDLE monitoring.');
          addAudit(actor, 'EMERGENCY_RESET', 'aerx_001', 'Cleared emergency stop state');
          s.commandAcks[channel] = {
            cmdId: payload.cmdId,
            status: 'accepted',
            reason: 'Emergency stop cleared; system in IDLE',
            actualState: false,
            executedAt: now(),
          };
        }
      } else if (channel === 'compressor') {
        if (payload.pinHash !== SIM_MANUAL_PIN_DIGEST) {
          s.commandAcks[channel] = {
            cmdId: payload.cmdId,
            status: 'rejected',
            reason: 'Hardware PIN verification failed',
            actualState: s.status.compressor,
            executedAt: now(),
          };
          addAlert('PIN_REJECTED', 'warning', 'Invalid Manual PIN Attempt', `Rejected manual compressor command from ${actor?.email || 'user'}.`);
        } else if (payload.action === 'EXIT_MANUAL') {
          s.status.operatingMode = 'AUTO';
          setCompressor(false);
          s.status.cycleState = s.status.emergencyStopped ? 'EMERGENCY_STOP' : 'IDLE';
          s.status.remainingSeconds = 0;
          s._simMeta.manualRunRemaining = 0;
          addAudit(actor, 'EXIT_MANUAL_MODE', 'relay_1_compressor', 'Returned compressor to AUTO mode');
          s.commandAcks[channel] = {
            cmdId: payload.cmdId,
            status: 'accepted',
            reason: 'Exited manual override; AUTO mode resumed',
            actualState: false,
            executedAt: now(),
          };
        } else if (payload.action === 'ON') {
          if (s.status.emergencyStopped) {
            s.commandAcks[channel] = {
              cmdId: payload.cmdId,
              status: 'rejected',
              reason: 'Emergency Stop is active. Reset first.',
              actualState: false,
              executedAt: now(),
            };
          } else if (s.status.sensorError) {
            s.commandAcks[channel] = {
              cmdId: payload.cmdId,
              status: 'rejected',
              reason: 'Blocked: DS18B20 sensor fault active.',
              actualState: false,
              executedAt: now(),
            };
          } else if (s.status.minOffRemainingSeconds > 0) {
            s.commandAcks[channel] = {
              cmdId: payload.cmdId,
              status: 'rejected',
              reason: `Compressor min-OFF lock active (${s.status.minOffRemainingSeconds}s remaining).`,
              actualState: false,
              executedAt: now(),
            };
          } else {
            s.status.operatingMode = 'MANUAL';
            s.status.cycleState = 'MANUAL';
            setCompressor(true);
            s._simMeta.manualRunRemaining = Number(s.config.maxManualCompressorDuration) || 600;
            s.status.remainingSeconds = s._simMeta.manualRunRemaining;
            s.status.phaseTotalSeconds = s._simMeta.manualRunRemaining;
            triggerBuzzer('CYCLE_STARTED', 1200);
            addAudit(actor, 'COMPRESSOR_MANUAL_ON', 'relay_1_compressor', 'Manual compressor energized after PIN verification');
            s.commandAcks[channel] = {
              cmdId: payload.cmdId,
              status: 'accepted',
              reason: `Compressor ON (safety limit ${s._simMeta.manualRunRemaining}s)`,
              actualState: true,
              executedAt: now(),
            };
          }
        } else if (payload.action === 'OFF') {
          s.status.operatingMode = 'MANUAL';
          s.status.cycleState = 'MANUAL';
          setCompressor(false);
          s.status.remainingSeconds = 0;
          s._simMeta.manualRunRemaining = 0;
          triggerBuzzer('CYCLE_STOPPED', 1200);
          addAudit(actor, 'COMPRESSOR_MANUAL_OFF', 'relay_1_compressor', 'Manual compressor turned OFF');
          s.commandAcks[channel] = {
            cmdId: payload.cmdId,
            status: 'accepted',
            reason: `Compressor OFF (min-OFF lock ${s.status.minOffRemainingSeconds}s)`,
            actualState: false,
            executedAt: now(),
          };
        } else if (payload.action === 'VERIFY_PIN') {
          s.commandAcks[channel] = {
            cmdId: payload.cmdId,
            status: 'accepted',
            reason: 'PIN verified by hardware',
            actualState: s.status.compressor,
            executedAt: now(),
          };
        }
      } else if (channel === 'pump') {
        if (payload.action === 'ON') {
          if (s.status.emergencyStopped) {
            s.commandAcks[channel] = {
              cmdId: payload.cmdId,
              status: 'rejected',
              reason: 'Emergency Stop is active.',
              actualState: false,
              executedAt: now(),
            };
          } else {
            s.status.pump = true;
            s.status.pumpRemainingSeconds = Number(s.config.pumpTimeout) || 180;
            addAudit(actor, 'PUMP_ON', 'relay_2_pump', `Water pump turned ON (timeout ${s.status.pumpRemainingSeconds}s)`);
            s.commandAcks[channel] = {
              cmdId: payload.cmdId,
              status: 'accepted',
              reason: `Water pump ON (${s.status.pumpRemainingSeconds}s safety timer)`,
              actualState: true,
              executedAt: now(),
            };
          }
        } else {
          s.status.pump = false;
          s.status.pumpRemainingSeconds = 0;
          addAudit(actor, 'PUMP_OFF', 'relay_2_pump', 'Water pump turned OFF');
          s.commandAcks[channel] = {
            cmdId: payload.cmdId,
            status: 'accepted',
            reason: 'Water pump OFF',
            actualState: false,
            executedAt: now(),
          };
        }
      } else if (channel === 'fan') {
        if (payload.action === 'ON') {
          if (s.status.emergencyStopped) {
            s.commandAcks[channel] = {
              cmdId: payload.cmdId,
              status: 'rejected',
              reason: 'Emergency Stop is active.',
              actualState: false,
              executedAt: now(),
            };
          } else {
            s.status.fan = true;
            addAudit(actor, 'FAN_ON', 'relay_3_fan', '12V cooling fan turned ON');
            s.commandAcks[channel] = {
              cmdId: payload.cmdId,
              status: 'accepted',
              reason: 'Cooling fan ON',
              actualState: true,
              executedAt: now(),
            };
          }
        } else {
          s.status.fan = false;
          addAudit(actor, 'FAN_OFF', 'relay_3_fan', '12V cooling fan turned OFF');
          s.commandAcks[channel] = {
            cmdId: payload.cmdId,
            status: 'accepted',
            reason: 'Cooling fan OFF',
            actualState: false,
            executedAt: now(),
          };
        }
      } else if (channel === 'buzzerTest') {
        triggerBuzzer('TEST_CHIME', 1400);
        s.commandAcks[channel] = {
          cmdId: payload.cmdId,
          status: 'accepted',
          reason: 'Buzzer test pattern executed',
          actualState: true,
          executedAt: now(),
        };
      }

      s.status.activeCommandId = payload.cmdId;
      persistState();
      emit('status');
      emit('commandAcks');
    }, 420);
  },

  async updateConfig(newConfig, actor) {
    const s = loadState();
    s.config = {
      ...s.config,
      ...newConfig,
      updatedAt: now(),
      updatedBy: actor?.email || 'admin',
    };
    if (newConfig.operatingMode === 'AUTO' && !s.status.emergencyStopped && !s.status.sensorError) {
      s.status.operatingMode = 'AUTO';
      if (s.status.cycleState === 'MANUAL') s.status.cycleState = 'IDLE';
    }
    addAudit(actor, 'CONFIG_UPDATE', 'aerx_001/config', `Threshold ${s.config.temperatureThreshold}°C, ON ${s.config.compressorOnDuration}s, OFF ${s.config.compressorOffDuration}s`);
    persistState();
    emit('config');
    emit('status');
  },

  async acknowledgeAlert(alertId, actor) {
    const s = loadState();
    if (s.alerts[alertId]) {
      s.alerts[alertId].acknowledged = true;
      s.alerts[alertId].acknowledgedBy = actor?.email || 'operator';
      persistState();
      emit('alerts');
    }
  },

  async approveRegistration(uid, actor) {
    const s = loadState();
    const reg = s.registrations[uid];
    if (!reg) return;
    s.registrations[uid] = { ...reg, status: 'approved', reviewedAt: now(), reviewedBy: actor?.uid };
    s.users[uid] = {
      uid,
      name: reg.name,
      email: reg.email,
      status: 'approved',
      role: 'user',
      createdAt: reg.createdAt,
      approvedAt: now(),
      approvedBy: actor?.uid,
      lastLoginAt: null,
    };
    addAudit(actor, 'USER_APPROVED', reg.email, 'Registration approved');
    persistState();
    emit('registrations');
    emit('users');
  },

  async rejectRegistration(uid, actor, note = '') {
    const s = loadState();
    const reg = s.registrations[uid];
    if (!reg) return;
    s.registrations[uid] = { ...reg, status: 'rejected', reviewedAt: now(), reviewedBy: actor?.uid, note };
    s.users[uid] = {
      uid,
      name: reg.name,
      email: reg.email,
      status: 'rejected',
      role: 'user',
      createdAt: reg.createdAt,
      lastLoginAt: null,
    };
    addAudit(actor, 'USER_REJECTED', reg.email, note || 'Registration rejected');
    persistState();
    emit('registrations');
    emit('users');
  },

  async setUserStatus(uid, status, actor) {
    const s = loadState();
    if (!s.users[uid]) return;
    s.users[uid].status = status;
    addAudit(actor, status === 'approved' ? 'USER_ENABLED' : 'USER_DISABLED', s.users[uid].email, `Status changed to ${status}`);
    persistState();
    emit('users');
  },

  // Simulator diagnostic triggers (strictly for preview testing)
  toggleSensorFault() {
    const s = loadState();
    s._simMeta.sensorFaultInjected = !s._simMeta.sensorFaultInjected;
    simTick();
  },

  toggleOffline() {
    const s = loadState();
    s._simMeta.offlineInjected = !s._simMeta.offlineInjected;
    if (s._simMeta.offlineInjected) {
      s.status.online = false;
      addAlert('DEVICE_OFFLINE', 'warning', 'Simulated ESP32 Offline', 'Device heartbeat stopped for testing disconnect UI.');
    } else {
      s.status.online = true;
      s.status.lastHeartbeat = now();
      addAlert('DEVICE_RECONNECTED', 'normal', 'Simulated ESP32 Reconnected', 'Heartbeat and telemetry resumed.');
    }
    persistState();
    emit('status');
  },

  forceThresholdDrop() {
    const s = loadState();
    s.telemetry.temperature = Number(s.config.temperatureThreshold) - 0.8;
    s.status.minOffRemainingSeconds = 0;
    persistState();
    simTick();
  },

  resetSimulator() {
    state = createInitialState();
    processedCmdIds.clear();
    persistState();
    ['telemetry', 'status', 'config', 'commandAcks', 'history.temperature', 'history.cycles', 'alerts', 'users', 'registrations', 'auditLogs'].forEach(emit);
  },

  isSensorFaultInjected() {
    return Boolean(loadState()._simMeta.sensorFaultInjected);
  },

  isOfflineInjected() {
    return Boolean(loadState()._simMeta.offlineInjected);
  },
};
