/* ============================================================================
   AERX WATER — Shared Portal Controller (User & Admin Dashboards)
   Handles sidebar routing, live clock, all 12 KPI tiles, simulator ribbon,
   Cycle History, Alerts & Notifications, Profile, and Logout.
   ============================================================================ */

import { logoutUser, exitSimulatorMode, requestPasswordReset } from './auth.js';
import {
  subscribeTelemetry,
  subscribeStatus,
  subscribeConfig,
  subscribeCommandAcks,
  subscribeTemperatureHistory,
  subscribeCycleHistory,
  subscribeAlerts,
  acknowledgeAlert,
} from './database.js';
import {
  updateGauge,
  updateStateMachineUI,
  updateHistoryCharts,
  initAnalyticsControls,
  resizeCharts,
} from './monitoring.js';
import { initControls, renderControlsUI } from './controls.js';
import { Simulator } from './simulator.js';
import {
  escapeHtml,
  formatTemp,
  formatCountdown,
  formatDurationHuman,
  formatRelativeTime,
  formatTimestamp,
  getInitials,
  cycleStateBadge,
  severityBadge,
  exportToCsv,
  showToast,
} from './utils.js';

const VIEW_TITLES = {
  overview: ['System Overview', 'Real-time atmospheric water telemetry & automation summary'],
  monitoring: ['Live Monitoring', 'DS18B20 temperature gauge, sensor diagnostics & live state loop'],
  controls: ['Device Controls', 'Three-channel relay control with hardware acknowledgement'],
  analytics: ['Temperature Analytics', 'Historical trends against configured cooling threshold'],
  history: ['Cycle History', 'Complete log of completed & interrupted cooling cycles'],
  alerts: ['Alerts & Notifications', 'System warnings, sensor failures & threshold events'],
  profile: ['Profile & Session', 'Account information, password reset & sign out'],
  devices: ['Connected Devices', 'ESP32 hardware health, Wi-Fi signal & firmware details'],
  users: ['User Management', 'Approve pending registrations and manage operator access'],
  settings: ['System Settings', 'Configure thresholds, timers & buzzer alert behavior'],
  audit: ['Audit Log', 'Chronological trail of operator commands & admin changes'],
};

let state = {
  telemetry: {},
  status: {},
  config: {},
  acks: {},
  tempHistory: {},
  cycles: {},
  alerts: {},
  alertFilter: 'all',
  cycleSearch: '',
  cycleModeFilter: 'all',
};

function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function setBadge(id, cls, label, pulse = false) {
  const el = document.getElementById(id);
  if (!el) return;
  el.className = `badge ${cls}`;
  el.innerHTML = `<span class="badge-dot${pulse ? ' pulse' : ''}"></span>${escapeHtml(label)}`;
}

function renderKPIs() {
  const t = state.telemetry || {};
  const s = state.status || {};
  const c = state.config || {};
  const alertList = Object.values(state.alerts || {});
  const unackedCount = alertList.filter((a) => !a.acknowledged).length;

  const sensorOk = !s.sensorError && (!t.sensorStatus || t.sensorStatus === 'OK');
  const dhtOk = !t.dhtStatus || t.dhtStatus === 'OK';
  const hasAmbient = typeof t.ambientTemperature === 'number' && !Number.isNaN(t.ambientTemperature);
  const hasHumidity = typeof t.humidity === 'number' && !Number.isNaN(t.humidity);
  const diffVal =
    typeof t.tempDiff === 'number' && !Number.isNaN(t.tempDiff)
      ? t.tempDiff
      : (sensorOk && hasAmbient ? Number((t.ambientTemperature - t.temperature).toFixed(1)) : null);
  const hasDiff = diffVal !== null && !Number.isNaN(diffVal);

  const online = Boolean(s.online);
  const compOn = Boolean(s.compressor);
  const pumpOn = Boolean(s.pump);
  const fanOn = Boolean(s.fan);
  const buzzOn = Boolean(s.buzzer);
  const fsm = cycleStateBadge(s.cycleState);

  // 1. Current temperature
  setText('kpi-temp', sensorOk ? formatTemp(t.temperature) : 'SENSOR ERR');
  setText('kpi-temp-meta', sensorOk ? `Sensor: ${t.sensorStatus || 'OK'}` : `Fault: ${t.sensorStatus || 'DISCONNECTED'}`);
  document.getElementById('kpi-card-temp')?.classList.toggle('red', !sensorOk);

  // Environmental DHT11 Temp, Humidity & ΔT Diff
  setText('kpi-env-temp', hasAmbient ? formatTemp(t.ambientTemperature) : (dhtOk ? '--.-°C' : 'DHT ERR'));
  setText('kpi-env-temp-meta', `DHT11: ${t.dhtStatus || 'Waiting'}`);
  setText('kpi-humidity', hasHumidity ? `${Number(t.humidity).toFixed(1)}%` : (dhtOk ? '--.-%' : 'DHT ERR'));
  setText('kpi-humidity-meta', hasHumidity ? 'Relative ambient moisture' : 'Awaiting DHT11 reading');
  setText('kpi-temp-diff', hasDiff ? `${diffVal >= 0 ? '+' : ''}${Number(diffVal).toFixed(1)}°C` : '--.-°C');
  setText('kpi-temp-diff-meta', hasDiff ? 'Ambient (DHT11) − Coil (DS18B20)' : 'Needs both sensors OK');

  // 2. Threshold
  setText('kpi-threshold', formatTemp(c.temperatureThreshold));
  setText('kpi-threshold-meta', `ON ${formatDurationHuman(c.compressorOnDuration)} / OFF ${formatDurationHuman(c.compressorOffDuration)}`);

  // 3. Compressor status
  setBadge('kpi-comp-badge', compOn ? 'badge-green' : 'badge-red', compOn ? 'ON' : 'OFF', compOn);
  setText('kpi-comp', compOn ? 'ACTIVE' : 'STOPPED');
  setText('kpi-comp-meta', `Mode: ${s.operatingMode || 'AUTO'}${(s.minOffRemainingSeconds || 0) > 0 ? ` • Lock ${s.minOffRemainingSeconds}s` : ''}`);

  // 4. Cooling cycle status
  setBadge('kpi-cycle-badge', fsm.cls, fsm.label, fsm.pulse);
  setText('kpi-cycle', String(s.cycleState || 'IDLE').replaceAll('_', ' '));
  setText('kpi-cycle-meta', s.emergencyStopped ? 'Emergency stop engaged' : 'Autonomous ESP32 loop');

  // 5. Countdown timer
  setText('kpi-countdown', formatCountdown(s.remainingSeconds || 0));
  setText('kpi-countdown-meta', compOn ? 'ON timer remaining' : (s.cycleState === 'DRAINING_REST' ? 'Drain/rest remaining' : 'Idle / waiting'));

  // 6. Water pump status
  setBadge('kpi-pump-badge', pumpOn ? 'badge-green' : 'badge-red', pumpOn ? 'ON' : 'OFF', pumpOn);
  setText('kpi-pump', pumpOn ? 'RUNNING' : 'OFF');
  setText('kpi-pump-meta', pumpOn ? `Timeout in ${formatCountdown(s.pumpRemainingSeconds || 0)}` : `Safety limit: ${c.pumpTimeout || 180}s`);

  // 7. Cooling fan status
  setBadge('kpi-fan-badge', fanOn ? 'badge-green' : 'badge-red', fanOn ? 'ON' : 'OFF', fanOn);
  setText('kpi-fan', fanOn ? 'RUNNING' : 'OFF');
  setText('kpi-fan-meta', 'Manual relay channel 3');

  // 8. Buzzer status
  setBadge('kpi-buzzer-badge', buzzOn ? 'badge-orange' : 'badge-blue', buzzOn ? 'ALERTING' : 'STANDBY', buzzOn);
  setText('kpi-buzzer', buzzOn ? String(s.buzzerPattern || 'BEEP') : 'SILENT');
  setText('kpi-buzzer-meta', c.buzzerEnabled === false ? 'Notifications muted' : 'Alert patterns active');

  // 9. ESP32 online/offline status
  setBadge('kpi-esp-badge', online ? 'badge-green' : 'badge-red', online ? 'ONLINE' : 'OFFLINE', online);
  setBadge('topbar-esp-badge', online ? 'badge-green' : 'badge-red', online ? 'ESP32 ONLINE' : 'ESP32 OFFLINE', online);
  setText('kpi-esp', online ? 'CONNECTED' : 'OFFLINE');
  setText('kpi-esp-meta', online ? `RSSI ${s.wifiRssi ?? '--'} dBm • v${s.firmwareVersion || '1.0.0'}` : 'Heartbeat lost');

  // 10. Last sensor update
  setText('kpi-last-update', t.timestamp ? formatRelativeTime(t.timestamp) : 'Waiting...');
  setText('kpi-last-update-meta', t.timestamp ? formatTimestamp(t.timestamp) : 'No packet yet');

  // 11. Total operating cycles
  setText('kpi-cycles', String(s.totalCycles ?? 0));
  setText('kpi-cycles-meta', s.lastCycleAt ? `Last: ${formatRelativeTime(s.lastCycleAt)}` : 'No completed cycles yet');

  // 12. System alerts
  setText('kpi-alerts', String(unackedCount));
  setText('kpi-alerts-meta', `${alertList.length} total recorded`);
  setBadge('kpi-alerts-badge', unackedCount > 0 ? 'badge-orange' : 'badge-green', unackedCount > 0 ? `${unackedCount} Active` : 'Normal', unackedCount > 0);

  const navAlertBadge = document.getElementById('nav-alerts-badge');
  if (navAlertBadge) {
    navAlertBadge.textContent = String(unackedCount);
    navAlertBadge.classList.toggle('hidden', unackedCount === 0);
  }

  // Live monitoring extra diagnostics
  setText('mon-sensor-raw', sensorOk ? formatTemp(t.temperature) : `${t.temperature ?? 'ERR'} (${t.sensorStatus})`);
  setText('mon-env-temp', hasAmbient ? formatTemp(t.ambientTemperature) : (t.dhtStatus || '—'));
  setText('mon-humidity', hasHumidity ? `${Number(t.humidity).toFixed(1)}%` : (t.dhtStatus || '—'));
  setText('mon-temp-diff', hasDiff ? `${diffVal >= 0 ? '+' : ''}${Number(diffVal).toFixed(1)}°C` : '—');
  setText('mon-dht-status', t.dhtStatus || 'Waiting');
  setText('mon-rssi', s.wifiRssi ? `${s.wifiRssi} dBm` : '—');
  setText('mon-uptime', s.uptimeSeconds ? formatDurationHuman(s.uptimeSeconds) : '—');
  setText('mon-fw', s.firmwareVersion || '—');
  setText('mon-mode', s.operatingMode || 'AUTO');
  setText('mon-minoff', `${s.minOffRemainingSeconds || 0}s`);
  setText('mon-heartbeat', s.lastHeartbeat ? formatRelativeTime(s.lastHeartbeat) : 'Never');

  // Offline / fault ribbon update
  const ribbon = document.getElementById('system-alert-ribbon');
  if (ribbon) {
    if (s.emergencyStopped) {
      ribbon.className = 'mode-ribbon offline';
      ribbon.innerHTML = '<span><strong>EMERGENCY STOP ACTIVE:</strong> All relay outputs are forced OFF. Reset from Device Controls to resume.</span>';
      ribbon.classList.remove('hidden');
    } else if (s.sensorError) {
      ribbon.className = 'mode-ribbon offline';
      ribbon.innerHTML = '<span><strong>DS18B20 SENSOR FAILURE:</strong> Compressor automatically shut down to protect hardware. Check wiring &amp; 4.7KΩ pull-up resistor.</span>';
      ribbon.classList.remove('hidden');
    } else if (!online && state.status.lastHeartbeat !== undefined) {
      ribbon.className = 'mode-ribbon warning';
      ribbon.innerHTML = '<span><strong>ESP32 OFFLINE:</strong> Showing last reported state. Real-time hardware commands cannot be acknowledged until reconnection.</span>';
      ribbon.classList.remove('hidden');
    } else {
      ribbon.classList.add('hidden');
    }
  }

  // Update Admin connected devices card if present
  setBadge('dev-online-badge', online ? 'badge-green' : 'badge-red', online ? 'ONLINE' : 'OFFLINE', online);
  setText('dev-last-seen', s.lastHeartbeat ? formatTimestamp(s.lastHeartbeat) : 'Never');
  setText('dev-rssi', s.wifiRssi ? `${s.wifiRssi} dBm` : '—');
  setText('dev-uptime', formatDurationHuman(s.uptimeSeconds || 0));
  setText('dev-fw', s.firmwareVersion || '1.0.0');
  setText('dev-cycles', String(s.totalCycles ?? 0));
}

function renderCycleHistory() {
  const tbody = document.getElementById('cycles-table-body');
  if (!tbody) return;
  const rows = Object.values(state.cycles || {})
    .filter((r) => r && r.cycleNumber !== undefined)
    .sort((a, b) => (b.startTime || 0) - (a.startTime || 0))
    .filter((r) => {
      if (state.cycleModeFilter !== 'all' && String(r.mode || '').toUpperCase() !== state.cycleModeFilter) {
        return false;
      }
      if (state.cycleSearch) {
        const hay = `#${r.cycleNumber} ${r.status} ${r.mode} ${r.reason || ''}`.toLowerCase();
        return hay.includes(state.cycleSearch);
      }
      return true;
    });

  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-state">No cooling cycles match your filter yet.</td></tr>';
    return;
  }

  tbody.innerHTML = rows
    .map((r) => {
      const ok = String(r.status || '').toUpperCase() === 'COMPLETED';
      return `
        <tr>
          <td class="mono"><strong>#${escapeHtml(r.cycleNumber)}</strong></td>
          <td class="mono">${escapeHtml(formatTimestamp(r.startTime))}</td>
          <td class="mono">${formatTemp(r.startTemp)} → ${formatTemp(r.endTemp)}</td>
          <td class="mono">${formatDurationHuman(r.durationSeconds || 0)}</td>
          <td class="mono">${formatDurationHuman(r.restDurationSeconds || 0)}</td>
          <td><span class="badge ${r.mode === 'MANUAL' ? 'badge-orange' : 'badge-cyan'}">${escapeHtml(r.mode || 'AUTO')}</span></td>
          <td><span class="badge ${ok ? 'badge-green' : 'badge-red'}">${escapeHtml(r.status || 'UNKNOWN')}</span></td>
        </tr>
      `;
    })
    .join('');
}

function renderAlertsList(session) {
  const container = document.getElementById('alerts-list');
  const overviewList = document.getElementById('overview-alerts-list');
  const all = Object.entries(state.alerts || {})
    .map(([id, data]) => ({ id, ...data }))
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

  const renderItem = (a) => {
    const sev = String(a.severity || 'info').toLowerCase();
    return `
      <div class="alert-item ${escapeHtml(sev)}${a.acknowledged ? ' acked' : ''}">
        <div style="flex:1; min-width:0;">
          <div style="display:flex; align-items:center; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.2rem;">
            <span class="badge ${severityBadge(sev)}">${escapeHtml(sev)}</span>
            <span class="alert-title">${escapeHtml(a.title || a.type || 'System Event')}</span>
          </div>
          <div class="alert-msg">${escapeHtml(a.message || '')}</div>
          <div class="alert-time">${formatTimestamp(a.timestamp)} • ${escapeHtml(a.source || 'ESP32')}${a.acknowledged ? ` • Ack by ${escapeHtml(a.acknowledgedBy || 'user')}` : ''}</div>
        </div>
        ${
          a.acknowledged
            ? '<span class="badge badge-green">ACKED</span>'
            : `<button type="button" class="btn btn-ghost btn-sm" data-ack-alert="${escapeHtml(a.id)}">Acknowledge</button>`
        }
      </div>
    `;
  };

  if (overviewList) {
    const top = all.slice(0, 4);
    overviewList.innerHTML = top.length ? top.map(renderItem).join('') : '<div class="empty-state">No alerts recorded yet.</div>';
  }

  if (container) {
    const filtered =
      state.alertFilter === 'all'
        ? all
        : state.alertFilter === 'unacked'
        ? all.filter((a) => !a.acknowledged)
        : all.filter((a) => String(a.severity || '').toLowerCase() === state.alertFilter);

    container.innerHTML = filtered.length
      ? filtered.map(renderItem).join('')
      : '<div class="empty-state">No alerts in this category.</div>';
  }

  document.querySelectorAll('[data-ack-alert]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await acknowledgeAlert(btn.dataset.ackAlert, session);
        showToast('Alert Acknowledged', 'Marked as reviewed.', 'success');
      } catch (err) {
        showToast('Error', err?.message || 'Could not acknowledge alert.', 'error');
      }
    });
  });
}

function setupSidebarRouting(defaultView = 'overview') {
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  const menuBtn = document.getElementById('mobile-menu-btn');

  const closeDrawer = () => {
    sidebar?.classList.remove('open');
    backdrop?.classList.remove('open');
  };
  menuBtn?.addEventListener('click', () => {
    sidebar?.classList.toggle('open');
    backdrop?.classList.toggle('open');
  });
  backdrop?.addEventListener('click', closeDrawer);

  function activateView(viewName) {
    const target = document.getElementById(`view-${viewName}`) ? viewName : defaultView;
    document.querySelectorAll('.view-section').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${target}`);
    });
    document.querySelectorAll('[data-view]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === target);
    });
    const [title, sub] = VIEW_TITLES[target] || ['Dashboard', 'AERX WATER'];
    setText('topbar-title', title);
    setText('topbar-sub', sub);
    if (window.location.hash !== `#${target}`) {
      history.replaceState(null, '', `#${target}`);
    }
    closeDrawer();
    setTimeout(resizeCharts, 80);
  }

  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => activateView(btn.dataset.view));
  });

  const initialHash = window.location.hash.replace('#', '').trim();
  activateView(initialHash || defaultView);
  window.addEventListener('hashchange', () => {
    const h = window.location.hash.replace('#', '').trim();
    if (h) activateView(h);
  });
}

function setupSimulatorRibbon(session) {
  const ribbon = document.getElementById('sim-mode-ribbon');
  if (!ribbon) return;
  if (session.mode !== 'simulator') {
    ribbon.classList.add('hidden');
    return;
  }
  ribbon.classList.remove('hidden');
  ribbon.innerHTML = `
    <div><strong>SIMULATOR MODE</strong> — Local browser preview (not connected to Firebase). Test hardware edge cases:</div>
    <div class="sim-controls-inline">
      <button type="button" class="btn btn-secondary btn-sm" id="sim-drop-temp">Hit Threshold</button>
      <button type="button" class="btn btn-warning btn-sm" id="sim-toggle-sensor">${Simulator.isSensorFaultInjected() ? 'Restore Sensor' : 'Fault Sensor'}</button>
      <button type="button" class="btn btn-danger btn-sm" id="sim-toggle-offline">${Simulator.isOfflineInjected() ? 'Reconnect ESP32' : 'Go Offline'}</button>
      <button type="button" class="btn btn-ghost btn-sm" id="sim-reset-all">Reset Data</button>
      <button type="button" class="btn btn-ghost btn-sm" id="sim-exit-mode">Exit Sim</button>
    </div>
  `;
  ribbon.querySelector('#sim-drop-temp').onclick = () => {
    Simulator.forceThresholdDrop();
    showToast('Threshold Simulated', 'Temperature forced below threshold.', 'info');
  };
  ribbon.querySelector('#sim-toggle-sensor').onclick = (e) => {
    Simulator.toggleSensorFault();
    e.target.textContent = Simulator.isSensorFaultInjected() ? 'Restore Sensor' : 'Fault Sensor';
  };
  ribbon.querySelector('#sim-toggle-offline').onclick = (e) => {
    Simulator.toggleOffline();
    e.target.textContent = Simulator.isOfflineInjected() ? 'Reconnect ESP32' : 'Go Offline';
  };
  ribbon.querySelector('#sim-reset-all').onclick = () => {
    Simulator.resetSimulator();
    showToast('Simulator Reset', 'Restored initial simulated state.', 'info');
  };
  ribbon.querySelector('#sim-exit-mode').onclick = () => exitSimulatorMode();
}

export function mountSharedPortal(session, { onConfig, onStatus } = {}) {
  // User profile chrome
  const initials = getInitials(session.name, session.email);
  setText('sidebar-user-avatar', initials);
  setText('sidebar-user-name', session.name || 'Operator');
  setText('sidebar-user-email', session.email || '');
  setText('profile-avatar-lg', initials);
  setText('profile-name', session.name || 'Operator');
  setText('profile-email', session.email || '');
  setText('profile-role', session.isAdmin ? 'Administrator' : 'Approved Operator');
  setText('profile-uid', session.uid || '—');
  setText('profile-mode', session.mode === 'firebase' ? 'Firebase Live (Spark)' : 'Local Simulator Preview');

  // Clock tick + relative time refresher
  const tickClock = () => {
    const el = document.getElementById('live-clock');
    if (el) el.textContent = new Date().toLocaleTimeString();
    if (state.telemetry.timestamp) {
      setText('kpi-last-update', formatRelativeTime(state.telemetry.timestamp));
    }
    if (state.status.lastHeartbeat) {
      setText('mon-heartbeat', formatRelativeTime(state.status.lastHeartbeat));
    }
  };
  tickClock();
  setInterval(tickClock, 1000);

  // Logout & Password Reset
  document.querySelectorAll('[data-logout]').forEach((btn) => {
    btn.addEventListener('click', () => logoutUser());
  });
  document.getElementById('profile-reset-pw')?.addEventListener('click', async () => {
    if (session.mode !== 'firebase') {
      showToast('Simulator Mode', 'Password reset emails require live Firebase Auth.', 'info');
      return;
    }
    try {
      await requestPasswordReset(session.email);
      showToast('Email Sent', `Password reset link sent to ${session.email}.`, 'success');
    } catch (err) {
      showToast('Error', err?.message || 'Failed to send reset email.', 'error');
    }
  });

  // Alert & Cycle filters
  document.querySelectorAll('[data-alert-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-alert-filter]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.alertFilter = btn.dataset.alertFilter;
      renderAlertsList(session);
    });
  });

  document.getElementById('cycle-search')?.addEventListener('input', (e) => {
    state.cycleSearch = e.target.value.trim().toLowerCase();
    renderCycleHistory();
  });
  document.getElementById('cycle-mode-filter')?.addEventListener('change', (e) => {
    state.cycleModeFilter = e.target.value;
    renderCycleHistory();
  });
  document.getElementById('export-cycles-csv')?.addEventListener('click', () => {
    const rows = Object.values(state.cycles || {}).sort((a, b) => (b.startTime || 0) - (a.startTime || 0));
    if (!rows.length) {
      showToast('No Cycles', 'Nothing to export yet.', 'warning');
      return;
    }
    exportToCsv(
      `aerx_water_cycles_${new Date().toISOString().slice(0, 10)}.csv`,
      ['Cycle #', 'Start ISO', 'End ISO', 'Start Temp (C)', 'End Temp (C)', 'ON Duration (s)', 'Rest Duration (s)', 'Mode', 'Status'],
      rows.map((r) => [
        r.cycleNumber,
        r.startTime ? new Date(r.startTime).toISOString() : '',
        r.endTime ? new Date(r.endTime).toISOString() : '',
        r.startTemp ?? '',
        r.endTemp ?? '',
        r.durationSeconds ?? '',
        r.restDurationSeconds ?? '',
        r.mode ?? '',
        r.status ?? '',
      ])
    );
    showToast('CSV Exported', `Exported ${rows.length} cycle records.`, 'success');
  });

  setupSidebarRouting('overview');
  setupSimulatorRibbon(session);
  initAnalyticsControls();
  initControls(session);

  // Real-time subscriptions
  subscribeTelemetry((telemetry) => {
    state.telemetry = telemetry || {};
    updateGauge(state.telemetry.temperature, state.telemetry.sensorStatus, state.config.temperatureThreshold);
    renderKPIs();
  });

  subscribeStatus((status) => {
    state.status = status || {};
    updateStateMachineUI(state.status, state.config);
    renderControlsUI(state.status, state.config, state.acks);
    renderKPIs();
    if (onStatus) onStatus(state.status);
  });

  subscribeConfig((config) => {
    state.config = config || {};
    updateGauge(state.telemetry.temperature, state.telemetry.sensorStatus, state.config.temperatureThreshold);
    updateStateMachineUI(state.status, state.config);
    updateHistoryCharts(state.tempHistory, state.config.temperatureThreshold);
    renderControlsUI(state.status, state.config, state.acks);
    renderKPIs();
    if (onConfig) onConfig(state.config);
  });

  subscribeCommandAcks((acks) => {
    state.acks = acks || {};
    renderControlsUI(state.status, state.config, state.acks);
  });

  subscribeTemperatureHistory((history) => {
    state.tempHistory = history || {};
    updateHistoryCharts(state.tempHistory, state.config.temperatureThreshold);
    updateGauge(state.telemetry.temperature, state.telemetry.sensorStatus, state.config.temperatureThreshold);
  });

  subscribeCycleHistory((cycles) => {
    state.cycles = cycles || {};
    renderCycleHistory();
  });

  subscribeAlerts((alerts) => {
    state.alerts = alerts || {};
    renderAlertsList(session);
    renderKPIs();
  });
}
