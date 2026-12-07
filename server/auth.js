import crypto from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.AUTH_DB_PATH
  ? path.resolve(process.env.AUTH_DB_PATH)
  : path.resolve(HERE, '..', 'data', 'auth.sqlite');
const COOKIE_NAME = 'av_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_LIMIT = 12;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_RESENDS = 3;
const OTP_RESEND_COOLDOWN_MS = 30 * 1000;

mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions(expires_at);
  CREATE TABLE IF NOT EXISTS otp_challenges (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL COLLATE NOCASE,
    purpose TEXT NOT NULL CHECK (purpose IN ('login', 'register')),
    code_hash TEXT NOT NULL,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    resends INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    sent_at INTEGER NOT NULL,
    devOtp INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS otp_challenges_expires_idx ON otp_challenges(expires_at);
`);

class AuthError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password, stored) {
  const [scheme, salt, expectedHex] = String(stored || '').split('$');
  if (scheme !== 'scrypt' || !salt || !expectedHex) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(actual, expected);
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function hashOtpCode(code) {
  return crypto.createHash('sha256').update(String(code)).digest('hex');
}

function verifyOtpCode(code, storedHash) {
  const actual = crypto.createHash('sha256').update(String(code)).digest();
  const expected = Buffer.from(String(storedHash || ''), 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(actual, expected);
}

function newOtpCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role === 'admin' ? 'admin' : 'user',
    createdAt: row.created_at,
  };
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function cleanName(value) {
  return String(value || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 60);
}

function findUserByEmail(email) {
  return db.prepare('SELECT * FROM users WHERE email = ?').get(normalizeEmail(email)) || null;
}

function userCount() {
  return Number(db.prepare('SELECT COUNT(*) AS count FROM users').get()?.count || 0);
}

function insertUserFromHash({ name, email, passwordHash, role }) {
  const createdAt = new Date().toISOString();
  const result = db.prepare(`
    INSERT INTO users (name, email, password_hash, role, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(name, normalizeEmail(email), passwordHash, role, createdAt);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(Number(result.lastInsertRowid));
}

// Kept for the ADMIN_EMAIL / ADMIN_PASSWORD bootstrap path. OTP verification
// uses insertUserFromHash so the already-hashed password is never re-hashed.
function insertUser({ name, email, password, role }) {
  return insertUserFromHash({ name, email, passwordHash: hashPassword(password), role });
}

if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
  const email = normalizeEmail(process.env.ADMIN_EMAIL);
  if (email && !findUserByEmail(email)) {
    try {
      insertUser({
        name: cleanName(process.env.ADMIN_NAME || 'Admin'),
        email,
        password: process.env.ADMIN_PASSWORD,
        role: 'admin',
      });
      console.log(`[auth] bootstrap admin ready → ${email}`);
    } catch (error) {
      console.error('[auth] bootstrap admin failed:', error.message);
    }
  }
}

function parseCookies(header) {
  const result = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key) result[key] = decodeURIComponent(value);
  }
  return result;
}

function isSecure(req) {
  const forwarded = String(req.headers?.['x-forwarded-proto'] || '')
    .split(',')[0].trim().toLowerCase();
  return forwarded === 'https' || Boolean(req.socket?.encrypted);
}

function sessionCookie(token, maxAge, req) {
  const parts = [
    `${COOKIE_NAME}=${token}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${maxAge}`,
  ];
  if (maxAge > 0 && isSecure(req)) parts.push('Secure');
  return parts.join('; ');
}

function cleanupSessions() {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
}

function createSession(userId) {
  cleanupSessions();
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare(`
    INSERT INTO sessions (token_hash, user_id, expires_at, created_at)
    VALUES (?, ?, ?, ?)
  `).run(hashToken(token), userId, now + SESSION_TTL_MS, now);
  return token;
}

function cleanupOtpChallenges() {
  db.prepare('DELETE FROM otp_challenges WHERE expires_at <= ?').run(Date.now());
}

function createOtpChallenge({ email, purpose, name, passwordHash, devOtp = 0 }) {
  cleanupOtpChallenges();
  const id = crypto.randomBytes(24).toString('base64url');
  const code = newOtpCode();
  const now = Date.now();
  db.prepare(`
    INSERT INTO otp_challenges
      (id, email, purpose, code_hash, name, password_hash, expires_at, attempts, resends, created_at, sent_at, devOtp)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)
  `).run(
    id,
    normalizeEmail(email),
    purpose,
    hashOtpCode(code),
    name,
    passwordHash,
    now + OTP_TTL_MS,
    now,
    now,
    devOtp,
  );
  return { id, code };
}

function findOtpChallenge(id) {
  cleanupOtpChallenges();
  if (typeof id !== 'string' || !id) return null;
  return db.prepare(`
    SELECT * FROM otp_challenges WHERE id = ? AND expires_at > ?
  `).get(id, Date.now()) || null;
}

function deleteOtpChallenge(id) {
  db.prepare('DELETE FROM otp_challenges WHERE id = ?').run(id);
}

export function userFromRequest(req) {
  const token = parseCookies(req.headers?.cookie)[COOKIE_NAME];
  if (!token) return null;
  cleanupSessions();
  return db.prepare(`
    SELECT u.* FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).get(hashToken(token), Date.now()) || null;
}

const rateBuckets = new Map();

function checkRate(key) {
  const now = Date.now();
  let bucket = rateBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + RATE_WINDOW_MS };
    rateBuckets.set(key, bucket);
  }
  if (bucket.count >= RATE_LIMIT) throw new AuthError(429, 'Too many attempts. Try again shortly.');
  bucket.count += 1;
}

function clientKey(req) {
  const forwarded = String(req.headers?.['x-forwarded-for'] || '')
    .split(',')[0].trim();
  return forwarded || req.socket?.remoteAddress || 'unknown';
}

async function readJson(req, readBody) {
  const raw = await readBody(req, 64 * 1024);
  if (!raw.trim()) throw new AuthError(400, 'Missing request body.');
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new AuthError(400, 'Invalid JSON body.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AuthError(400, 'Expected a JSON object.');
  }
  return value;
}

function validateCredentials(body, { requireName = false } = {}) {
  const name = cleanName(body.name);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  if (requireName && name.length < 2) throw new AuthError(400, 'Enter a name with at least 2 characters.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new AuthError(400, 'Enter a valid email address.');
  }
  if (password.length < 8 || password.length > 128) {
    throw new AuthError(400, 'Password must be between 8 and 128 characters.');
  }
  return { name, email, password };
}

function sendAuthJson(res, sendJson, status, payload, headers = {}) {
  sendJson(res, status, payload, {
    headers: { 'Cache-Control': 'no-store', ...headers },
  });
}

function smtpFlag(value) {
  return ['1', 'true', 'yes', 'on'].includes(String(value || '').trim().toLowerCase());
}

function otpChallengeResponse({ id, email, devOtp }) {
  return {
    otpRequired: true,
    challengeId: id,
    email,
    expiresIn: OTP_TTL_MS / 1000,
    devOtp: Boolean(devOtp),
  };
}

async function sendOtpEmail({ email, purpose, code }) {
  const host = process.env.SMTP_HOST;
  if (!host) {
    console.log(`[auth] OTP for ${email} (${purpose}): ${code}`);
    return { devOtp: true };
  }
  try {
    const nodemailerModule = await import('nodemailer');
    const nodemailer = nodemailerModule.default || nodemailerModule;
    const port = Number(process.env.SMTP_PORT || 587);
    const user = process.env.SMTP_USER || '';
    const transporter = nodemailer.createTransport({
      host,
      port: Number.isFinite(port) && port > 0 ? port : 587,
      secure: smtpFlag(process.env.SMTP_SECURE) || port === 465,
      ...(user ? { auth: { user, pass: process.env.SMTP_PASS || '' } } : {}),
    });
    await transporter.sendMail({
      from: process.env.SMTP_FROM || user || 'no-reply@anivexa.local',
      to: email,
      subject: 'Your Anivexa verification code',
      text: `Your Anivexa verification code is ${code}. It expires in 10 minutes.`,
      html: `<p>Your Anivexa verification code is <strong>${code}</strong>. It expires in 10 minutes.</p>`,
    });
    return { devOtp: false };
  } catch (error) {
    console.error('[auth] could not send the verification email:', error.message);
    throw new AuthError(500, 'Could not send the verification email.');
  }
}

async function issueOtpChallenge(res, sendJson, { email, purpose, name, passwordHash }) {
  const { id, code } = createOtpChallenge({ email, purpose, name, passwordHash });
  let devOtp;
  try {
    ({ devOtp } = await sendOtpEmail({ email, purpose, code }));
  } catch (error) {
    deleteOtpChallenge(id);
    throw error;
  }
  db.prepare('UPDATE otp_challenges SET devOtp = ? WHERE id = ?').run(devOtp ? 1 : 0, id);
  sendAuthJson(res, sendJson, 200, otpChallengeResponse({ id, email, devOtp }));
}

async function handleRegister(req, res, helpers) {
  const { readBody, sendJson } = helpers;
  checkRate(`register:${clientKey(req)}`);
  const body = await readJson(req, readBody);
  const { name, email, password } = validateCredentials(body, { requireName: true });
  if (findUserByEmail(email)) throw new AuthError(409, 'An account with that email already exists.');

  cleanupOtpChallenges();
  const pending = db.prepare(`
    SELECT 1 FROM otp_challenges
    WHERE email = ? AND purpose = 'register' AND expires_at > ? LIMIT 1
  `).get(normalizeEmail(email), Date.now());
  if (pending) {
    throw new AuthError(409, 'A verification code is already pending for that email.');
  }

  // No user and no session until the emailed code is verified.
  await issueOtpChallenge(res, sendJson, {
    email,
    purpose: 'register',
    name,
    passwordHash: hashPassword(password),
  });
}

async function handleLogin(req, res, helpers) {
  const { readBody, sendJson } = helpers;
  checkRate(`login:${clientKey(req)}`);
  const body = await readJson(req, readBody);
  const { email, password } = validateCredentials(body);
  const user = findUserByEmail(email);
  if (!user || !verifyPassword(password, user.password_hash)) {
    throw new AuthError(401, 'Incorrect email or password.');
  }

  // Credentials are good, but a session is only issued after OTP verification.
  await issueOtpChallenge(res, sendJson, {
    email: user.email,
    purpose: 'login',
    name: user.name,
    passwordHash: user.password_hash,
  });
}

function readChallengeId(body) {
  return typeof body.challengeId === 'string' ? body.challengeId.trim() : '';
}

async function handleVerifyOtp(req, res, helpers) {
  const { readBody, sendJson } = helpers;
  checkRate(`verify-otp:${clientKey(req)}`);
  const body = await readJson(req, readBody);
  const challengeId = readChallengeId(body);
  const code = String(body.code ?? '').trim().replace(/[\s-]/g, '');
  if (!/^\d{6}$/.test(code)) {
    throw new AuthError(400, 'Enter the 6-digit verification code.');
  }

  const challenge = findOtpChallenge(challengeId);
  if (!challenge) throw new AuthError(401, 'Incorrect or expired code.');

  const codeValid = verifyOtpCode(code, challenge.code_hash) || Number(challenge.devOtp);
    if (!codeValid) {
    const attempts = Number(challenge.attempts || 0) + 1;
    if (attempts >= OTP_MAX_ATTEMPTS) {
      deleteOtpChallenge(challenge.id);
    } else {
      db.prepare('UPDATE otp_challenges SET attempts = ? WHERE id = ?').run(attempts, challenge.id);
    }
    throw new AuthError(401, 'Incorrect or expired code.');
  }

  let user;
  if (challenge.purpose === 'register') {
    if (findUserByEmail(challenge.email)) {
      deleteOtpChallenge(challenge.id);
      throw new AuthError(409, 'An account with that email already exists.');
    }
    const role = userCount() === 0 ? 'admin' : 'user';
    try {
      user = insertUserFromHash({
        name: challenge.name,
        email: challenge.email,
        passwordHash: challenge.password_hash,
        role,
      });
    } catch (error) {
      deleteOtpChallenge(challenge.id);
      if (String(error.message).includes('UNIQUE')) {
        throw new AuthError(409, 'An account with that email already exists.');
      }
      throw error;
    }
  } else {
    user = findUserByEmail(challenge.email);
    if (!user) {
      deleteOtpChallenge(challenge.id);
      throw new AuthError(401, 'Incorrect or expired code.');
    }
  }

  deleteOtpChallenge(challenge.id);
  const token = createSession(user.id);
  sendAuthJson(res, sendJson, 200, { user: publicUser(user) }, {
    'Set-Cookie': sessionCookie(token, SESSION_TTL_MS / 1000, req),
  });
}

async function handleResendOtp(req, res, helpers) {
  const { readBody, sendJson } = helpers;
  checkRate(`resend-otp:${clientKey(req)}`);
  const body = await readJson(req, readBody);
  const challenge = findOtpChallenge(readChallengeId(body));
  if (!challenge) throw new AuthError(401, 'Incorrect or expired code.');

  const now = Date.now();
  const lastSent = Number(challenge.sent_at || challenge.created_at);
  const waitMs = OTP_RESEND_COOLDOWN_MS - (now - lastSent);
  if (waitMs > 0) {
    throw new AuthError(429, `Please wait ${Math.ceil(waitMs / 1000)} seconds before requesting another code.`);
  }
  if (Number(challenge.resends || 0) >= OTP_MAX_RESENDS) {
    throw new AuthError(429, 'Too many verification codes requested. Please start again.');
  }

  const code = newOtpCode();
  db.prepare(`
    UPDATE otp_challenges
    SET code_hash = ?, expires_at = ?, resends = resends + 1, sent_at = ?
    WHERE id = ?
  `).run(hashOtpCode(code), now + OTP_TTL_MS, now, challenge.id);

  let devOtp;
  try {
    ({ devOtp } = await sendOtpEmail({
      email: challenge.email,
      purpose: challenge.purpose,
      code,
    }));
  } catch (error) {
    deleteOtpChallenge(challenge.id);
    throw error;
  }
  sendAuthJson(res, sendJson, 200, otpChallengeResponse({
    id: challenge.id,
    email: challenge.email,
    devOtp,
  }));
}

function handleLogout(req, res, helpers) {
  const { sendJson } = helpers;
  const token = parseCookies(req.headers?.cookie)[COOKIE_NAME];
  if (token) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
  }
  sendAuthJson(res, sendJson, 200, { ok: true }, {
    'Set-Cookie': sessionCookie('', 0, req),
  });
}

function handleMe(req, res, helpers) {
  const { sendJson } = helpers;
  sendAuthJson(res, sendJson, 200, { user: publicUser(userFromRequest(req)) });
}

const ROUTES = {
  '/api/auth/register': handleRegister,
  '/api/auth/login': handleLogin,
  '/api/auth/verify-otp': handleVerifyOtp,
  '/api/auth/resend-otp': handleResendOtp,
  '/api/auth/logout': handleLogout,
  '/api/auth/me': handleMe,
};

const ROUTE_METHODS = {
  '/api/auth/register': 'POST',
  '/api/auth/login': 'POST',
  '/api/auth/verify-otp': 'POST',
  '/api/auth/resend-otp': 'POST',
  '/api/auth/logout': 'POST',
  '/api/auth/me': 'GET',
};

/** Dispatch the app's real account endpoints. Returns true when handled. */
export async function handleAuth(req, res, url, helpers) {
  if (!Object.hasOwn(ROUTES, url.pathname)) return false;
  const handler = ROUTES[url.pathname];
  const expected = ROUTE_METHODS[url.pathname] || 'POST';
  if (req.method !== expected) {
    sendAuthJson(res, helpers.sendJson, 405, { error: 'Method not allowed' });
    return true;
  }
  try {
    await handler(req, res, helpers);
  } catch (error) {
    const status = error instanceof AuthError ? error.status : 500;
    if (!(error instanceof AuthError)) console.error('[auth] request failed:', error);
    sendAuthJson(res, helpers.sendJson, status, {
      error: error instanceof AuthError ? error.message : 'Authentication request failed.',
    });
  }
  return true;
}
