const config = require('../../config');
const access = require('../../lib/access');
const { asyncHandler, HttpError } = require('../../lib/errors');
const repo = require('./users.repository');
const password = require('./password');

// Sitzungen über ein Cookie. Gespeichert wird nur der Hash des Tokens; die Sitzung endet nach
// SESSION_IDLE_HOURS ohne Aktivität, spätestens nach SESSION_MAX_DAYS.
const COOKIE = 'sid';
const secure = config.publicUrl.startsWith('https://');

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function setCookie(res, value, maxAgeSec) {
  const attrs = [`${COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (secure) attrs.push('Secure');
  res.append('Set-Cookie', attrs.join('; '));
}

const clearCookie = (res) => setCookie(res, '', 0);

/** Nach erfolgreicher Anmeldung: neue Sitzung, Cookie setzen */
async function startSession(req, res, user) {
  const t = password.token();
  const maxAge = config.auth.sessionMaxDays * 86400;
  await repo.insertSession({
    id: t.hash, user_id: user.id, expires_at: new Date(Date.now() + maxAge * 1000), ip: req.ip, user_agent: req.get('user-agent'),
  });
  setCookie(res, t.value, maxAge);
}

async function endSession(req, res) {
  if (req.sessionId) await repo.deleteSession(req.sessionId);
  clearCookie(res);
}

/** Lädt die Sitzung (falls vorhanden): req.user mit permissions, res.locals.currentUser */
const loadSession = asyncHandler(async (req, res, next) => {
  req.user = null;
  res.locals.currentUser = null;
  const raw = parseCookies(req.headers.cookie)[COOKIE];
  if (raw && raw.length >= 40 && raw.length <= 60) {
    const id = password.hashToken(raw);
    const s = await repo.findSession(id);
    const now = Date.now();
    const idleLimit = config.auth.sessionIdleHours * 3600000;
    if (s && new Date(s.expires_at) > now && now - new Date(s.last_seen_at) < idleLimit) {
      const user = await repo.findById(s.user_id);
      if (user && user.is_active && user.has_password) {
        user.is_admin = !!user.is_admin;
        user.permissions = user.is_admin ? {} : await repo.permissions(user.id);
        req.user = user;
        req.sessionId = id;
        res.locals.currentUser = user;
        // Merkzettel in der Seitenleiste, nur für Seiten
        if (req.method === 'GET' || req.method === 'POST') res.locals.myNote = req.path.startsWith('/api/') ? '' : await repo.noteOf(user.id);
        // Aktivität höchstens einmal pro Minute schreiben
        if (now - new Date(s.last_seen_at) > 60000) await repo.touchSession(id);
      } else if (s) await repo.deleteSession(id);
    } else {
      if (s) await repo.deleteSession(id);
      clearCookie(res);
    }
  }
  res.locals.can = (area, level) => access.can(req.user, area, level);
  res.locals.canPath = (path, method) => access.canPath(req.user, path, method);
  // Für die Seite: wo diese Person ändern darf (Präfixe); null = Admin oder nicht angemeldet. public/js/access.js sperrt damit die übrigen Formulare.
  res.locals.writePaths = req.user && !req.user.is_admin
    ? [...access.list().filter((x) => access.can(req.user, x.key, 'write')).flatMap((x) => x.prefixes), '/admin/profil'] : null;
  next();
});

/**
 * Schutz gegen untergeschobene Formulare (CSRF): Ändernde Anfragen mit Sitzung müssen von der eigenen Seite kommen.
 * Zusätzlich zum Cookie mit SameSite=Lax.
 */
function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || !req.user) return next();
  const src = req.get('origin') || req.get('referer');
  let host = null;
  try { host = src ? new URL(src).host : null; } catch (err) { host = null; }
  const own = [req.get('host'), new URL(config.publicUrl).host];
  if (host && own.includes(host)) return next();
  next(new HttpError(403, 'Die Anfrage kam nicht von dieser Seite. Bitte laden Sie die Seite neu und versuchen Sie es noch einmal.'));
}

// Für alle Angemeldeten, ohne eigenen Bereich
const ALWAYS = ['/admin/profil', '/admin/hilfe'];

/** Schutz für /admin: anmelden, dann Recht des Bereichs prüfen (ansehen = GET, sonst bearbeiten) */
function requireAccess(req, res, next) {
  const path = req.baseUrl + req.path;
  if (!req.user) {
    if (req.method === 'GET') return res.redirect(`/anmelden?weiter=${encodeURIComponent(req.originalUrl)}`);
    return next(new HttpError(401, 'Bitte melden Sie sich an.'));
  }
  if (ALWAYS.some((p) => path === p || path.startsWith(`${p}/`))) return next();
  if (access.canPath(req.user, path, req.method)) return next();
  const a = access.areaFor(path);
  const what = ['GET', 'HEAD'].includes(req.method) ? 'ansehen' : 'bearbeiten';
  next(new HttpError(403, a ? `Sie dürfen den Bereich „${a.label}“ nicht ${what}.` : 'Diesen Bereich dürfen nur Admins verwenden.'));
}

module.exports = { loadSession, sameOrigin, requireAccess, startSession, endSession, clearCookie };
