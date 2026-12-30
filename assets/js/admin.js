/* ============================================================================
   AERX WATER — Admin Dashboard Extension Controller
   Extends the shared portal with:
   - Pending Registration Approval / Rejection
   - Registered Users Enable / Disable
   - System Settings (synced to ESP32 via Firebase)
   - Audit Logs
   ============================================================================ */

import {
  subscribeUsers,
  subscribeRegistrations,
  subscribeAuditLogs,
  approveUserRegistration,
  rejectUserRegistration,
  setRegisteredUserStatus,
} from './database.js';
import { initSettingsForm, populateSettingsForm } from './settings.js';
import {
  escapeHtml,
  formatTimestamp,
  showToast,
} from './utils.js';

let adminState = {
  users: {},
  registrations: {},
  auditLogs: {},
  userFilter: 'all',
  userSearch: '',
};

function renderPendingRequests(session) {
  const tbody = document.getElementById('pending-users-body');
  const badge = document.getElementById('nav-pending-badge');
  const countEl = document.getElementById('admin-pending-count');

  const pending = Object.entries(adminState.registrations || {})
    .map(([uid, r]) => ({ uid, ...r }))
    .filter((r) => r.status === 'pending')
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  if (badge) {
    badge.textContent = String(pending.length);
    badge.classList.toggle('hidden', pending.length === 0);
  }
  if (countEl) countEl.textContent = String(pending.length);

  if (!tbody) return;
  if (!pending.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="empty-state">No pending registration requests.</td></tr>';
    return;
  }

  tbody.innerHTML = pending
    .map(
      (r) => `
      <tr>
        <td><strong>${escapeHtml(r.name || 'Unnamed')}</strong></td>
        <td class="mono">${escapeHtml(r.email || '')}</td>
        <td class="mono">${formatTimestamp(r.createdAt)}</td>
        <td style="text-align:right; white-space:nowrap;">
          <button type="button" class="btn btn-success btn-sm" data-approve="${escapeHtml(r.uid)}">Approve</button>
          <button type="button" class="btn btn-danger btn-sm" data-reject="${escapeHtml(r.uid)}">Reject</button>
        </td>
      </tr>
    `
    )
    .join('');

  tbody.querySelectorAll('[data-approve]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const uid = btn.dataset.approve;
      const rec = adminState.registrations[uid];
      btn.disabled = true;
      try {
        await approveUserRegistration(uid, rec, session);
        showToast('User Approved', `${rec?.email || uid} can now access the dashboard.`, 'success');
      } catch (err) {
        showToast('Approval Failed', err?.message || 'Permission denied.', 'error');
        btn.disabled = false;
      }
    });
  });

  tbody.querySelectorAll('[data-reject]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const uid = btn.dataset.reject;
      const rec = adminState.registrations[uid];
      btn.disabled = true;
      try {
        await rejectUserRegistration(uid, rec, session, 'Rejected by administrator');
        showToast('User Rejected', `${rec?.email || uid} has been denied access.`, 'warning');
      } catch (err) {
        showToast('Action Failed', err?.message || 'Permission denied.', 'error');
        btn.disabled = false;
      }
    });
  });
}

function renderRegisteredUsers(session) {
  const tbody = document.getElementById('registered-users-body');
  const totalEl = document.getElementById('admin-total-users');
  const approvedEl = document.getElementById('admin-approved-users');

  const users = Object.entries(adminState.users || {})
    .map(([uid, u]) => ({ uid, ...u }))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  if (totalEl) totalEl.textContent = String(users.length);
  if (approvedEl) approvedEl.textContent = String(users.filter((u) => u.status === 'approved').length);

  if (!tbody) return;
  const filtered = users.filter((u) => {
    if (adminState.userFilter !== 'all' && u.status !== adminState.userFilter) return false;
    if (adminState.userSearch) {
      const hay = `${u.name || ''} ${u.email || ''} ${u.role || ''} ${u.status || ''}`.toLowerCase();
      return hay.includes(adminState.userSearch);
    }
    return true;
  });

  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-state">No registered users match this filter.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered
    .map((u) => {
      const st = String(u.status || 'pending').toLowerCase();
      const stCls =
        st === 'approved' ? 'badge-green' : st === 'pending' ? 'badge-orange' : 'badge-red';
      const isSelf = u.uid === session.uid;
      const isTargetAdmin = u.role === 'admin';
      return `
        <tr>
          <td><strong>${escapeHtml(u.name || 'Unnamed')}</strong>${isSelf ? ' <span class="badge badge-cyan" style="margin-left:0.35rem;">You</span>' : ''}</td>
          <td class="mono">${escapeHtml(u.email || '')}</td>
          <td><span class="badge ${isTargetAdmin ? 'badge-cyan' : 'badge-blue'}">${escapeHtml(u.role || 'user')}</span></td>
          <td><span class="badge ${stCls}">${escapeHtml(st)}</span></td>
          <td style="text-align:right; white-space:nowrap;">
            ${
              isSelf || isTargetAdmin
                ? '<span style="color:var(--text-muted);font-size:0.78rem;">Protected</span>'
                : st === 'approved'
                ? `<button type="button" class="btn btn-warning btn-sm" data-set-status="disabled" data-uid="${escapeHtml(u.uid)}">Disable</button>`
                : `<button type="button" class="btn btn-success btn-sm" data-set-status="approved" data-uid="${escapeHtml(u.uid)}">Enable</button>`
            }
          </td>
        </tr>
      `;
    })
    .join('');

  tbody.querySelectorAll('[data-set-status]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const uid = btn.dataset.uid;
      const nextStatus = btn.dataset.setStatus;
      const rec = adminState.users[uid];
      btn.disabled = true;
      try {
        await setRegisteredUserStatus(uid, rec, nextStatus, session);
        showToast(
          nextStatus === 'approved' ? 'User Enabled' : 'User Disabled',
          `${rec?.email || uid} is now ${nextStatus}.`,
          nextStatus === 'approved' ? 'success' : 'warning'
        );
      } catch (err) {
        showToast('Update Failed', err?.message || 'Permission denied.', 'error');
        btn.disabled = false;
      }
    });
  });
}

function renderAuditLogs() {
  const tbody = document.getElementById('audit-table-body');
  if (!tbody) return;
  const rows = Object.values(adminState.auditLogs || {}).sort(
    (a, b) => (b.timestamp || 0) - (a.timestamp || 0)
  );
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-state">No audit events recorded yet.</td></tr>';
    return;
  }
  tbody.innerHTML = rows
    .map(
      (l) => `
      <tr>
        <td class="mono">${formatTimestamp(l.timestamp)}</td>
        <td class="mono">${escapeHtml(l.actorEmail || l.actorUid || 'system')}</td>
        <td><span class="badge badge-cyan">${escapeHtml(l.action || 'EVENT')}</span></td>
        <td class="mono">${escapeHtml(l.target || '')}</td>
        <td>${escapeHtml(l.details || '')}</td>
      </tr>
    `
    )
    .join('');
}

export function mountAdminFeatures(session) {
  initSettingsForm(session);

  document.getElementById('user-search-input')?.addEventListener('input', (e) => {
    adminState.userSearch = e.target.value.trim().toLowerCase();
    renderRegisteredUsers(session);
  });
  document.getElementById('user-status-filter')?.addEventListener('change', (e) => {
    adminState.userFilter = e.target.value;
    renderRegisteredUsers(session);
  });

  subscribeRegistrations((regs) => {
    adminState.registrations = regs || {};
    renderPendingRequests(session);
  });

  subscribeUsers((users) => {
    adminState.users = users || {};
    renderRegisteredUsers(session);
  });

  subscribeAuditLogs((logs) => {
    adminState.auditLogs = logs || {};
    renderAuditLogs();
  });

  return {
    onConfig: (config) => populateSettingsForm(config),
  };
}
