/* ============================================================================
   AERX WATER — Authentication & Route Authorization Layer
   Uses Firebase Auth Email/Password + custom claim (`admin: true`) +
   RTDB approval status (`users/{uid}/status === 'approved'`).
   Never trusts a role stored only in localStorage for real Firebase sessions.
   ============================================================================ */

import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut as fbSignOut,
  sendPasswordResetEmail,
  updateProfile,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  ref,
  get,
  set,
  onValue,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js';
import {
  getActiveRuntimeMode,
  getFirebaseServices,
  setSimulatorMode,
} from './firebase-config.js';
import { Simulator } from './simulator.js';

export function mapAuthError(err) {
  const code = err?.code || '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email or password.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a moment and try again.';
    case 'auth/network-request-failed':
      return 'Network error. Please check your internet connection.';
    default:
      return err?.message || 'Authentication failed. Please try again.';
  }
}

// Admin username/ID alias -> Firebase Auth email (NO password is ever stored here!)
const USERNAME_ALIASES = {
  'ajay-aerx': 'ajaykm5500@gmail.com',
};

export function resolveLoginEmail(identifier) {
  const raw = String(identifier || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw.includes('@')) return raw;
  return USERNAME_ALIASES[raw] || raw;
}

export async function loginUser(identifier, password) {
  const mode = getActiveRuntimeMode();
  if (mode === 'simulator') {
    throw new Error('Use the Simulator sign-in buttons below while in Local Simulator Mode.');
  }
  const email = resolveLoginEmail(identifier);
  if (!email.includes('@')) {
    throw new Error('Unknown User ID. Use your registered email address or admin ID.');
  }
  const { auth, db } = getFirebaseServices();
  const cred = await signInWithEmailAndPassword(auth, email, password);
  const tokenResult = await cred.user.getIdTokenResult(true);
  const isAdmin = tokenResult.claims?.admin === true;

  if (isAdmin) {
    return { user: cred.user, isAdmin: true, status: 'approved' };
  }

  // Check approved profile in RTDB
  const userSnap = await get(ref(db, `users/${cred.user.uid}`));
  if (userSnap.exists()) {
    const profile = userSnap.val();
    // Update lastLoginAt if approved
    if (profile.status === 'approved') {
      try {
        await set(ref(db, `users/${cred.user.uid}/lastLoginAt`), serverTimestamp());
      } catch {
        // Non-fatal
      }
    }
    return { user: cred.user, isAdmin: false, status: profile.status || 'pending', profile };
  }

  const regSnap = await get(ref(db, `registrations/${cred.user.uid}`));
  if (regSnap.exists()) {
    const reg = regSnap.val();
    return { user: cred.user, isAdmin: false, status: reg.status || 'pending', profile: reg };
  }

  return { user: cred.user, isAdmin: false, status: 'pending', profile: null };
}

export async function registerUser(name, email, password) {
  const mode = getActiveRuntimeMode();
  if (mode === 'simulator') {
    return Simulator.register(name.trim(), email.trim());
  }
  const { auth, db } = getFirebaseServices();
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  await updateProfile(cred.user, { displayName: name.trim() });

  // Write pending registration record ONLY (rules forbid setting approved/admin)
  await set(ref(db, `registrations/${cred.user.uid}`), {
    uid: cred.user.uid,
    name: name.trim(),
    email: email.trim().toLowerCase(),
    status: 'pending',
    role: 'user',
    createdAt: serverTimestamp(),
  });

  return { user: cred.user, status: 'pending' };
}

export async function requestPasswordReset(identifier) {
  const mode = getActiveRuntimeMode();
  if (mode === 'simulator') {
    return true;
  }
  const email = resolveLoginEmail(identifier);
  const { auth } = getFirebaseServices();
  await sendPasswordResetEmail(auth, email);
  return true;
}

export async function logoutUser() {
  const mode = getActiveRuntimeMode();
  if (mode === 'simulator') {
    Simulator.signOut();
    window.location.href = './login.html';
    return;
  }
  try {
    const { auth } = getFirebaseServices();
    await fbSignOut(auth);
  } catch {
    // ignore if unconfigured
  }
  window.location.href = './login.html';
}

export function enterSimulatorAndRedirect(role = 'admin') {
  setSimulatorMode(true);
  Simulator.signInAs(role);
  if (role === 'admin') {
    window.location.href = './admin.html';
  } else if (role === 'pending') {
    window.location.href = './pending.html';
  } else {
    window.location.href = './dashboard.html';
  }
}

export function exitSimulatorMode() {
  Simulator.signOut();
  setSimulatorMode(false);
  window.location.href = './login.html';
}

/**
 * Resolves the authenticated session for dashboard/admin/pending pages.
 * Enforces role and approval status via Firebase Auth ID token claims + RTDB.
 */
export function resolveSession({ requireRole = 'approved' } = {}) {
  return new Promise((resolve) => {
    const mode = getActiveRuntimeMode();

    if (mode === 'simulator') {
      const simUser = Simulator.getSession();
      if (!simUser) {
        window.location.href = './login.html';
        return;
      }
      const isAdmin = simUser.role === 'admin';
      if (requireRole === 'admin' && !isAdmin) {
        window.location.href = simUser.status === 'approved' ? './dashboard.html' : './pending.html';
        return;
      }
      if (requireRole === 'approved' && !isAdmin && simUser.status !== 'approved') {
        window.location.href = './pending.html';
        return;
      }
      resolve({
        mode: 'simulator',
        uid: simUser.uid,
        name: simUser.name,
        email: simUser.email,
        isAdmin,
        status: simUser.status,
        role: isAdmin ? 'admin' : 'user',
      });
      return;
    }

    if (mode === 'unconfigured') {
      window.location.href = './login.html';
      return;
    }

    const { auth, db } = getFirebaseServices();
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      unsub();
      if (!fbUser) {
        window.location.href = './login.html';
        return;
      }
      try {
        const tokenResult = await fbUser.getIdTokenResult(true);
        const isAdmin = tokenResult.claims?.admin === true;
        let status = isAdmin ? 'approved' : 'pending';
        let name = fbUser.displayName || fbUser.email?.split('@')[0] || 'Operator';

        if (!isAdmin) {
          const userSnap = await get(ref(db, `users/${fbUser.uid}`));
          if (userSnap.exists()) {
            const p = userSnap.val();
            status = p.status || 'pending';
            name = p.name || name;
          } else {
            const regSnap = await get(ref(db, `registrations/${fbUser.uid}`));
            if (regSnap.exists()) {
              const r = regSnap.val();
              status = r.status || 'pending';
              name = r.name || name;
            }
          }
        }

        if (requireRole === 'admin' && !isAdmin) {
          window.location.href = status === 'approved' ? './dashboard.html' : './pending.html';
          return;
        }
        if (requireRole === 'approved' && !isAdmin && status !== 'approved') {
          window.location.href = './pending.html';
          return;
        }

        resolve({
          mode: 'firebase',
          uid: fbUser.uid,
          name,
          email: fbUser.email,
          isAdmin,
          status,
          role: isAdmin ? 'admin' : 'user',
          fbUser,
        });
      } catch (err) {
        console.error('[Auth] Session resolution failed:', err);
        window.location.href = './login.html';
      }
    });
  });
}

/**
 * Live listener on `pending.html` so approved users enter immediately
 * without refreshing.
 */
export function watchApprovalStatus(uid, onUpdate) {
  const mode = getActiveRuntimeMode();
  if (mode === 'simulator') {
    const u1 = Simulator.subscribe('users', (users) => {
      if (users && users[uid]) onUpdate(users[uid].status);
    });
    const u2 = Simulator.subscribe('registrations', (regs) => {
      if (regs && regs[uid] && regs[uid].status !== 'pending') onUpdate(regs[uid].status);
    });
    return () => {
      u1();
      u2();
    };
  }
  const { db } = getFirebaseServices();
  const unsubUser = onValue(ref(db, `users/${uid}/status`), (snap) => {
    if (snap.exists()) onUpdate(snap.val());
  });
  const unsubReg = onValue(ref(db, `registrations/${uid}/status`), (snap) => {
    if (snap.exists()) onUpdate(snap.val());
  });
  return () => {
    unsubUser();
    unsubReg();
  };
}
