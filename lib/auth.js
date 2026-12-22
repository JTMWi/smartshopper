// Single-user sign-in: the password comes from APP_PASSWORD, is hashed with
// scrypt at start-up, and sessions live in the database.
import crypto from 'node:crypto';

// Cookie name is app-specific: several apps on one host share the cookie jar,
// and a plain-http page cannot replace another app's Secure cookie of the same name.
export const COOKIE_NAME = 'smartshopper_sid';
const SESSION_TTL = 30 * 24 * 3600 * 1000;
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60 * 1000;

export function hashPassword(password, salt = crypto.randomBytes(16)) {
  const key = crypto.scryptSync(password, salt, 64);
  return { salt, key };
}

export function buildAuth(db, env, { cookieSecure = false } = {}) {
  if (!env.APP_PASSWORD || env.APP_PASSWORD === 'change-me') {
    throw new Error('Set APP_PASSWORD in .env before starting');
  }
  const stored = hashPassword(env.APP_PASSWORD);

  function verify(password) {
    const { key } = hashPassword(String(password || ''), stored.salt);
    return key.length === stored.key.length && crypto.timingSafeEqual(key, stored.key);
  }

  function cookieFor(id) {
    const parts = [`${COOKIE_NAME}=${id}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${Math.floor(SESSION_TTL / 1000)}`];
    if (cookieSecure) parts.push('Secure');
    return parts.join('; ');
  }

  return {
    login(ip, password) {
      const a = db.getAttempts(ip);
      if (a.locked_until > Date.now()) {
        return { ok: false, status: 429, error: 'Too many attempts. Try again in a few minutes.' };
      }
      if (!verify(password)) {
        db.recordFailure(ip, LOCK_MS, MAX_FAILURES);
        return { ok: false, status: 401, error: 'Wrong password' };
      }
      db.clearFailures(ip);
      const id = crypto.randomBytes(32).toString('base64url');
      db.createSession(id, SESSION_TTL);
      return { ok: true, cookie: cookieFor(id) };
    },
    logout(sid) {
      if (sid) db.deleteSession(sid);
      return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${cookieSecure ? '; Secure' : ''}`;
    },
    sessionFrom(req) {
      const m = new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([A-Za-z0-9_-]+)`).exec(req.headers.cookie || '');
      if (!m) return null;
      return db.getSession(m[1]) ? m[1] : null;
    },
  };
}

/** Client IP, read from the right of X-Forwarded-For over a fixed number of proxy hops. */
export function clientIp(req, hops = 0) {
  if (hops > 0) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (xff.length >= hops) return xff[xff.length - hops];
  }
  return req.socket?.remoteAddress || 'unknown';
}
