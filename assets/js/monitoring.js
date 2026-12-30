/* ============================================================================
   AERX WATER — Live Monitoring & Temperature Analytics Module
   Renders circular DS18B20 thermal gauge, 4-state machine progress visualizer,
   and Chart.js interactive analytics with threshold overlay & CSV export.
   ============================================================================ */

import {
  formatTemp,
  formatCountdown,
  formatRelativeTime,
  cycleStateBadge,
  exportToCsv,
  showToast,
} from './utils.js';

const GAUGE_ARC_LEN = 290; // SVG arc circumference portion

let tempChart = null;
let liveSparkChart = null;
let currentRange = 'all';
let latestHistory = {};
let latestThreshold = -20;

export function updateGauge(temp, sensorStatus, threshold) {
  const fill = document.getElementById('gauge-fill');
  const valEl = document.getElementById('gauge-value');
  const threshEl = document.getElementById('gauge-threshold');
  const statusEl = document.getElementById('gauge-sensor-status');
  const minEl = document.getElementById('gauge-stat-min');
  const maxEl = document.getElementById('gauge-stat-max');
  const avgEl = document.getElementById('gauge-stat-avg');

  const isFault = sensorStatus && sensorStatus !== 'OK';
  if (valEl) {
    valEl.textContent = isFault ? 'ERR' : (temp === null || temp === undefined ? '--.-' : Number(temp).toFixed(1));
    valEl.setAttribute('fill', isFault ? '#ff4d6d' : '#f4f9ff');
  }
  if (threshEl) threshEl.textContent = formatTemp(threshold);
  if (statusEl) {
    statusEl.textContent = isFault ? sensorStatus : 'OK';
    statusEl.style.color = isFault ? 'var(--status-red)' : 'var(--status-green)';
  }

  if (fill) {
    if (isFault || temp === null || temp === undefined || Number.isNaN(Number(temp))) {
      fill.style.strokeDashoffset = String(GAUGE_ARC_LEN);
    } else {
      // Map -35°C..+45°C onto arc length
      const norm = Math.max(0, Math.min(1, (Number(temp) + 35) / 80));
      fill.style.strokeDashoffset = String(GAUGE_ARC_LEN * (1 - norm));
    }
  }

  const pts = Object.values(latestHistory || {})
    .filter((p) => p && p.sensorStatus === 'OK' && typeof p.temperature === 'number')
    .map((p) => p.temperature);
  if (pts.length > 0) {
    const mn = Math.min(...pts);
    const mx = Math.max(...pts);
    const av = pts.reduce((a, b) => a + b, 0) / pts.length;
    if (minEl) minEl.textContent = formatTemp(mn);
    if (maxEl) maxEl.textContent = formatTemp(mx);
    if (avgEl) avgEl.textContent = formatTemp(av);
  }
}

export function updateStateMachineUI(status = {}, config = {}) {
  const state = String(status.cycleState || 'IDLE').toUpperCase();
  const mode = String(status.operatingMode || 'AUTO').toUpperCase();
  const remaining = Number(status.remainingSeconds) || 0;
  const phaseTotal = Number(status.phaseTotalSeconds) || 0;
  const badgeInfo = cycleStateBadge(state);

  const badgeEl = document.getElementById('fsm-state-badge');
  if (badgeEl) {
    badgeEl.className = `badge ${badgeInfo.cls}`;
    badgeEl.innerHTML = `<span class="badge-dot${badgeInfo.pulse ? ' pulse' : ''}"></span>${badgeInfo.label}`;
  }

  const modeEl = document.getElementById('fsm-mode-badge');
  if (modeEl) {
    modeEl.className = `badge ${mode === 'MANUAL' ? 'badge-orange' : 'badge-cyan'}`;
    modeEl.textContent = `${mode} MODE`;
  }

  // Highlight active node(s) in every pipeline container
  document.querySelectorAll('[data-fsm-node]').forEach((node) => {
    const target = node.dataset.fsmNode;
    node.className = 'state-node';
    if (status.sensorError || status.emergencyStopped) {
      if (target === 'IDLE') node.classList.add('active-fault');
    } else if (state === 'COOLING' && target === 'COOLING') {
      node.classList.add('active-cooling');
    } else if ((state === 'DRAINING_REST' || state === 'DRAINING' || state === 'REST') && target === 'DRAINING_REST') {
      node.classList.add('active-draining');
    } else if ((state === 'RESTART_EVAL' || state === 'RESTART') && target === 'RESTART_EVAL') {
      node.classList.add('active-restart');
    } else if (state === 'IDLE' && target === 'IDLE') {
      node.classList.add('active-idle');
    }
  });

  const timerEl = document.getElementById('fsm-countdown');
  if (timerEl) timerEl.textContent = formatCountdown(remaining);

  const timerLabelEl = document.getElementById('fsm-countdown-label');
  if (timerLabelEl) {
    if (status.emergencyStopped) timerLabelEl.textContent = 'Emergency Stop Active — All Relays OFF';
    else if (status.sensorError) timerLabelEl.textContent = 'Sensor Failure — Fail-Safe Shutdown';
    else if (mode === 'MANUAL' && status.compressor) timerLabelEl.textContent = 'Manual Safety Auto-Stop Remaining';
    else if (state === 'COOLING') timerLabelEl.textContent = 'Cooling Cycle Remaining';
    else if (state === 'DRAINING_REST' || state === 'DRAINING') timerLabelEl.textContent = 'Draining / Rest Remaining';
    else if ((status.minOffRemainingSeconds || 0) > 0) timerLabelEl.textContent = `Compressor Min-OFF Lock (${status.minOffRemainingSeconds}s)`;
    else timerLabelEl.textContent = `Waiting for temp ≤ ${formatTemp(config.temperatureThreshold)}`;
  }

  const progEl = document.getElementById('fsm-progress');
  if (progEl) {
    const pct = phaseTotal > 0 ? Math.min(100, Math.max(0, ((phaseTotal - remaining) / phaseTotal) * 100)) : 0;
    progEl.style.width = `${pct.toFixed(1)}%`;
  }
}

function filterHistoryPoints(historyObj, range) {
  const now = Date.now();
  const cutoff =
    range === '1h'
      ? now - 3600 * 1000
      : range === '6h'
      ? now - 6 * 3600 * 1000
      : range === '24h'
      ? now - 24 * 3600 * 1000
      : 0;

  return Object.values(historyObj || {})
    .filter((p) => p && typeof p.temperature === 'number' && p.sensorStatus === 'OK' && (p.timestamp || 0) >= cutoff)
    .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
}

function formatAxisTime(ts) {
  const d = new Date(Number(ts));
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function ensureCharts() {
  if (typeof window.Chart === 'undefined') return;
  const Chart = window.Chart;

  const baseOptions = {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 250 },
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: {
        labels: { color: '#a2bad6', font: { family: 'Inter, sans-serif', size: 11 } },
      },
      tooltip: {
        backgroundColor: 'rgba(5, 16, 33, 0.96)',
        borderColor: 'rgba(0, 229, 255, 0.35)',
        borderWidth: 1,
        titleColor: '#f4f9ff',
        bodyColor: '#cbeeff',
        padding: 10,
      },
    },
    scales: {
      x: {
        ticks: { color: '#6580a3', maxTicksLimit: 8, font: { family: 'JetBrains Mono, monospace', size: 10 } },
        grid: { color: 'rgba(148, 184, 224, 0.06)' },
      },
      y: {
        ticks: {
          color: '#6580a3',
          font: { family: 'JetBrains Mono, monospace', size: 10 },
          callback: (v) => `${v}°C`,
        },
        grid: { color: 'rgba(148, 184, 224, 0.08)' },
      },
    },
  };

  const sparkCanvas = document.getElementById('live-temp-chart');
  if (sparkCanvas && !liveSparkChart) {
    liveSparkChart = new Chart(sparkCanvas.getContext('2d'), {
      type: 'line',
      data: {
        labels: [],
        datasets: [
          {
            label: 'DS18B20 (°C)',
            data: [],
            borderColor: '#00e5ff',
            backgroundColor: 'rgba(0, 229, 255, 0.14)',
            fill: true,
            tension: 0.32,
            borderWidth: 2,
            pointRadius: 1.5,
          },
          {
            label: 'Threshold (°C)',
            data: [],
            borderColor: '#ffab2e',
            borderDash: [6, 5],
            borderWidth: 1.6,
            pointRadius: 0,
            fill: false,
          },
        ],
      },
      options: baseOptions,
    });
  }

  const analyticsCanvas = document.getElementById('analytics-temp-chart');
  if (analyticsCanvas && !tempChart) {
    tempChart = new Chart(analyticsCanvas.getContext('2d'), {
      type: 'line',
      data: {
        labels: [],
        datasets: [
          {
            label: 'Coil Temp DS18B20 (°C)',
            data: [],
            borderColor: '#2af5d6',
            backgroundColor: 'rgba(42, 245, 214, 0.12)',
            fill: true,
            tension: 0.28,
            borderWidth: 2.2,
            pointRadius: 2.2,
          },
          {
            label: 'Env Temp DHT11 (°C)',
            data: [],
            borderColor: '#38bdf8',
            backgroundColor: 'transparent',
            borderWidth: 1.8,
            tension: 0.28,
            pointRadius: 1.5,
            fill: false,
          },
          {
            label: 'Diff ΔT (°C)',
            data: [],
            borderColor: '#a78bfa',
            backgroundColor: 'transparent',
            borderDash: [4, 4],
            borderWidth: 1.6,
            tension: 0.28,
            pointRadius: 0,
            fill: false,
          },
          {
            label: 'Threshold (°C)',
            data: [],
            borderColor: '#ff4d6d',
            borderDash: [7, 5],
            borderWidth: 1.6,
            pointRadius: 0,
            fill: false,
          },
        ],
      },
      options: baseOptions,
    });
  }
}

export function updateHistoryCharts(historyObj, threshold) {
  latestHistory = historyObj || {};
  if (threshold !== undefined && threshold !== null) {
    latestThreshold = Number(threshold);
  }
  ensureCharts();

  const recentPts = filterHistoryPoints(latestHistory, 'all').slice(-40);
  if (liveSparkChart) {
    liveSparkChart.data.labels = recentPts.map((p) => formatAxisTime(p.timestamp));
    liveSparkChart.data.datasets[0].data = recentPts.map((p) => p.temperature);
    liveSparkChart.data.datasets[1].data = recentPts.map(() => latestThreshold);
    liveSparkChart.update('none');
  }

  const filtered = filterHistoryPoints(latestHistory, currentRange);
  if (tempChart) {
    tempChart.data.labels = filtered.map((p) => formatAxisTime(p.timestamp));
    tempChart.data.datasets[0].data = filtered.map((p) => p.temperature);
    tempChart.data.datasets[1].data = filtered.map((p) => (typeof p.ambientTemperature === 'number' ? p.ambientTemperature : null));
    tempChart.data.datasets[2].data = filtered.map((p) => {
      if (typeof p.tempDiff === 'number') return p.tempDiff;
      if (typeof p.ambientTemperature === 'number' && typeof p.temperature === 'number') {
        return Number((p.ambientTemperature - p.temperature).toFixed(1));
      }
      return null;
    });
    tempChart.data.datasets[3].data = filtered.map(() => latestThreshold);
    tempChart.update('none');
  }

  // Update analytics summary cards
  const countEl = document.getElementById('analytics-count');
  const minEl = document.getElementById('analytics-min');
  const maxEl = document.getElementById('analytics-max');
  const avgEl = document.getElementById('analytics-avg');
  const belowEl = document.getElementById('analytics-below-threshold');

  if (countEl) countEl.textContent = String(filtered.length);
  if (filtered.length > 0) {
    const vals = filtered.map((p) => p.temperature);
    const below = vals.filter((v) => v <= latestThreshold).length;
    if (minEl) minEl.textContent = formatTemp(Math.min(...vals));
    if (maxEl) maxEl.textContent = formatTemp(Math.max(...vals));
    if (avgEl) avgEl.textContent = formatTemp(vals.reduce((a, b) => a + b, 0) / vals.length);
    if (belowEl) belowEl.textContent = `${Math.round((below / vals.length) * 100)}%`;
  } else {
    if (minEl) minEl.textContent = '--.-°C';
    if (maxEl) maxEl.textContent = '--.-°C';
    if (avgEl) avgEl.textContent = '--.-°C';
    if (belowEl) belowEl.textContent = '0%';
  }

  // Live monitoring raw snapshot
  const lastUpdateEl = document.getElementById('mon-last-update');
  if (lastUpdateEl && recentPts.length > 0) {
    lastUpdateEl.textContent = formatRelativeTime(recentPts[recentPts.length - 1].timestamp);
  }
}

export function initAnalyticsControls() {
  document.querySelectorAll('[data-chart-range]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-chart-range]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      currentRange = btn.dataset.chartRange;
      updateHistoryCharts(latestHistory, latestThreshold);
    });
  });

  const exportBtn = document.getElementById('export-temp-csv');
  if (exportBtn) {
    exportBtn.addEventListener('click', () => {
      const pts = filterHistoryPoints(latestHistory, currentRange);
      if (!pts.length) {
        showToast('No Data', 'There are no temperature readings to export yet.', 'warning');
        return;
      }
      exportToCsv(
        `aerx_water_temperature_${currentRange}_${new Date().toISOString().slice(0, 10)}.csv`,
        ['Timestamp ISO', 'Unix ms', 'Coil Temp DS18B20 (C)', 'Env Temp DHT11 (C)', 'Humidity (%)', 'Temp Diff (C)', 'Sensor Status'],
        pts.map((p) => [
          new Date(p.timestamp).toISOString(),
          p.timestamp,
          p.temperature,
          p.ambientTemperature ?? '',
          p.humidity ?? '',
          p.tempDiff ?? (typeof p.ambientTemperature === 'number' ? (p.ambientTemperature - p.temperature).toFixed(1) : ''),
          p.sensorStatus,
        ])
      );
      showToast('CSV Exported', `Exported ${pts.length} readings.`, 'success');
    });
  }
}

export function resizeCharts() {
  if (liveSparkChart) liveSparkChart.resize();
  if (tempChart) tempChart.resize();
}
