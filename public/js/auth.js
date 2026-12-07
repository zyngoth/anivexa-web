// Same-origin authentication state for Anivexa Web.
// The server owns the session cookie; this module mirrors the current user
// into a tiny observable store so views can re-render on auth changes.

const ENDPOINTS = {
  me: '/api/auth/me',
  register: '/api/auth/register',
  login: '/api/auth/login',
  verifyOtp: '/api/auth/verify-otp',
  resendOtp: '/api/auth/resend-otp',
  logout: '/api/auth/logout',
};

const FALLBACK_ERRORS = {
  400: 'Check the information you entered.',
  401: 'Email, password or verification code is incorrect.',
  403: 'You do not have access to that action.',
  409: 'An account with that email already exists.',
  429: 'Too many attempts. Please wait a moment and try again.',
  500: 'The server could not complete that request.',
};

export class AuthError extends Error {
  constructor(message, { status = 0, cause = null } = {}) {
    super(message || 'Authentication request failed.');
    this.name = 'AuthError';
    this.status = status;
    if (cause != null) this.cause = cause;
  }
}

let state = { user: null, loaded: false, error: null };
const subscribers = new Set();
let loadPromise = null;

function snapshot() {
  return {
    user: state.user ? { ...state.user } : null,
    loaded: state.loaded,
    error: state.error,
  };
}

function reportSubscriberFailure(error) {
  if (typeof console !== 'undefined' && console.error) {
    console.error('Auth subscriber failed:', error);
  }
}

function notify() {
  const current = snapshot();
  for (const fn of subscribers) {
    try {
      fn(current);
    } catch (error) {
      // A broken subscriber must never stop the rest from receiving the state.
      reportSubscriberFailure(error);
    }
  }
}

function commit(patch) {
  state = { ...state, ...patch };
  notify();
}

function normalizeUser(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const name = typeof value.name === 'string' ? value.name : '';
  const email = typeof value.email === 'string' ? value.email : '';
  if (!name && !email && value.id == null) return null;
  return {
    id: value.id ?? null,
    name,
    email,
    role: value.role === 'admin' ? 'admin' : 'user',
    createdAt: value.createdAt ?? null,
  };
}

/** Normalize the challenge returned by register/login/resend-otp. */
export function normalizeOtpChallenge(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new AuthError('Email verification could not be started.');
  }
  const challengeId = typeof payload.challengeId === 'string' ? payload.challengeId.trim() : '';
  if (!challengeId) {
    throw new AuthError('Email verification could not be started. Please try again.');
  }
  const email = typeof payload.email === 'string' ? payload.email.trim() : '';
  const seconds = Number(payload.expiresIn);
  return {
    otpRequired: true,
    challengeId,
    email,
    expiresIn: Number.isFinite(seconds) && seconds > 0 ? seconds : 600,
    devOtp: Boolean(payload.devOtp),
  };
}

async function parseBody(response) {
  let text = '';
  try {
    text = await response.text();
  } catch {
    return {};
  }
  if (!text) return {};
  try {
    const payload = JSON.parse(text);
    return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  } catch {
    return {};
  }
}

function messageFrom(payload, response, fallback) {
  const error = payload?.error;
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (typeof error === 'number' && Number.isFinite(error)) {
    return FALLBACK_ERRORS[error] || fallback;
  }
  if (error && typeof error === 'object') {
    const detail = error.message ?? error.detail ?? error.error;
    if (typeof detail === 'string' && detail.trim()) return detail.trim();
  }
  if (typeof payload?.message === 'string' && payload.message.trim()) {
    return payload.message.trim();
  }
  return FALLBACK_ERRORS[response?.status] || fallback;
}

async function request(path, { method = 'GET', body } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let response;
  try {
    response = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    throw new AuthError('Could not reach the server. Please try again.', { cause: error });
  }

  const payload = await parseBody(response);
  if (!response.ok) {
    throw new AuthError(
      messageFrom(payload, response, `Authentication request failed (HTTP ${response.status}).`),
      { status: response.status },
    );
  }
  return payload;
}

/** Fetch the current user once; concurrent callers share one in-flight request. */
export function loadAuth() {
  if (loadPromise) return loadPromise;
  if (state.loaded) return Promise.resolve(snapshot());

  loadPromise = (async () => {
    try {
      const payload = await request(ENDPOINTS.me, { method: 'GET' });
      commit({ user: normalizeUser(payload.user), loaded: true, error: null });
    } catch (error) {
      // A failed probe is still a settled load: the app can show signed-out UI.
      commit({ user: null, loaded: true, error: error?.message || 'Could not load your account.' });
    } finally {
      loadPromise = null;
    }
    return snapshot();
  })();

  return loadPromise;
}

/** Immutable-ish view of { user, loaded, error }. */
export function getAuth() {
  return snapshot();
}

export function currentUser() {
  return snapshot().user;
}

export function isAuthenticated() {
  return !!state.user;
}

export function isAdmin() {
  return state.user?.role === 'admin';
}

/** Subscribe to state changes. The callback fires immediately with current state. */
export function subscribe(fn) {
  if (typeof fn !== 'function') return () => {};
  subscribers.add(fn);
  try {
    fn(snapshot());
  } catch (error) {
    reportSubscriberFailure(error);
  }
  return () => {
    subscribers.delete(fn);
  };
}

export async function register({ name, email, password } = {}) {
  const payload = await request(ENDPOINTS.register, {
    method: 'POST',
    body: { name, email, password },
  });
  // Registration now issues an email challenge; no user/session is committed.
  return normalizeOtpChallenge(payload);
}

export async function login({ email, password } = {}) {
  const payload = await request(ENDPOINTS.login, {
    method: 'POST',
    body: { email, password },
  });
  // Login now issues an email challenge; no user/session is committed.
  return normalizeOtpChallenge(payload);
}

export async function verifyOtp({ challengeId, code } = {}) {
  const payload = await request(ENDPOINTS.verifyOtp, {
    method: 'POST',
    body: { challengeId, code },
  });
  const user = normalizeUser(payload.user);
  if (!user) {
    throw new AuthError('We could not confirm your account. Please try again.');
  }
  commit({ user, loaded: true, error: null });
  return user;
}

export async function resendOtp({ challengeId } = {}) {
  const payload = await request(ENDPOINTS.resendOtp, {
    method: 'POST',
    body: { challengeId },
  });
  return normalizeOtpChallenge(payload);
}

export async function logout() {
  try {
    await request(ENDPOINTS.logout, { method: 'POST' });
  } finally {
    // Even a network/server failure must leave the client signed out.
    commit({ user: null, loaded: true, error: null });
  }
}
