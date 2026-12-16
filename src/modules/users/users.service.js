const crypto = require('crypto');
const config = require('../../config');
const modules = require('../../lib/modules');
const access = require('../../lib/access');
const mailer = require('../../lib/mailer');
const { text } = require('../../lib/input');
const { HttpError, ValidationError } = require('../../lib/errors');
const { withTransaction } = require('../../db/pool');
const repo = require('./users.repository');
const password = require('./password');

const normEmail = (v) => (text(v) || '').toLowerCase();
const GENERIC_LOGIN_ERROR = 'E-Mail oder Passwort stimmt nicht, oder das Konto ist gesperrt.';

/* ---------- Anmelden ---------- */

// Zusätzlich zur Sperre je Konto: Fehlversuche je IP-Adresse (im Speicher, gilt je Prozess)
const ipFailures = new Map();
const IP_LIMIT = 20;
const IP_WINDOW_MS = 15 * 60000;

function ipBlocked(ip) {
  const e = ipFailures.get(ip);
  if (!e) return false;
  if (e.until < Date.now()) { ipFailures.delete(ip); return false; }
  return e.count >= IP_LIMIT;
}

function countIp(ip) {
  const e = ipFailures.get(ip);
  if (!e || e.until < Date.now()) ipFailures.set(ip, { count: 1, until: Date.now() + IP_WINDOW_MS });
  else e.count += 1;
  if (ipFailures.size > 10000) ipFailures.clear(); // Schutz gegen Speicherüberlauf
}

/** → Benutzer bei Erfolg; sonst ValidationError mit allgemeiner Meldung (verrät nicht, was nicht stimmt) */
async function login(body, ip) {
  const email = normEmail(body.email);
  const pw = typeof body.password === 'string' ? body.password : '';
  if (ipBlocked(ip)) throw new ValidationError({ login: 'Zu viele Fehlversuche. Bitte versuchen Sie es in 15 Minuten noch einmal.' });
  const u = email ? await repo.findForLogin(email) : null;
  const ok = await password.verify(pw, u && u.is_active ? u.password_hash : null);
  const locked = u && u.locked_until && new Date(u.locked_until) > new Date();
  if (!ok || locked || !u || !u.is_active) {
    countIp(ip);
    if (u && u.is_active && !locked) await repo.countFailure(u.id, config.auth.lockAfter, config.auth.lockMinutes);
    throw new ValidationError({ login: GENERIC_LOGIN_ERROR });
  }
  await repo.update(u.id, { failed_logins: 0, locked_until: null, last_login_at: new Date() });
  return u;
}

/** Nur relative Ziele innerhalb der Verwaltung, nie auf andere Seiten */
function safeNext(v) {
  const s = String(v || '');
  // Verwaltung oder Seite eines Codes (Scannen, lib/codes)
  const ok = /^\/(admin(\/|\?|$)|c\/[A-Za-z0-9_-]+$)/.test(s) && !s.includes('//') && !/[\\\s]/.test(s) && s.length < 500;
  return ok ? s : '/admin/events';
}

/* ---------- Links per E-Mail ---------- */

async function senderName() {
  if (!modules.isEnabled('messages')) return null;
  try {
    const s = await require('../messages/messages.repository').settings();
    return s && s.sender_name ? s.sender_name : null;
  } catch (err) {
    return null;
  }
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function sendLinkMail(user, purpose, link) {
  const from = await senderName();
  const invite = purpose === 'invite';
  const subject = invite ? 'Einladung zur Verwaltung: Passwort festlegen' : 'Passwort zurücksetzen';
  const valid = invite ? `${config.auth.inviteDays} Tage` : `${config.auth.resetMinutes} Minuten`;
  const intro = invite
    ? 'Sie haben Zugang zur Verwaltung der Veranstaltungen erhalten. Bitte legen Sie über diesen Link Ihr Passwort fest:'
    : 'Sie haben angefordert, Ihr Passwort zurückzusetzen. Über diesen Link legen Sie ein neues fest:';
  const outro = invite ? '' : 'Falls Sie das nicht angefordert haben, können Sie diese Mail ignorieren; Ihr Passwort bleibt dann unverändert.';
  await mailer.send({
    to: user.email, subject, fromName: from,
    text: `Guten Tag ${user.name},\n\n${intro}\n${link}\n\nDer Link gilt ${valid} und lässt sich nur einmal verwenden.\n${outro}\n`,
    html: `<p>Guten Tag ${esc(user.name)},</p><p>${esc(intro)}</p><p><a href="${esc(link)}">${esc(link)}</a></p>`
      + `<p>Der Link gilt ${valid} und lässt sich nur einmal verwenden.</p>${outro ? `<p>${esc(outro)}</p>` : ''}`,
  });
}

/** Neuer Link (frühere werden ungültig) → URL */
async function createLink(userId, purpose, conn = undefined) {
  const t = password.token();
  const ms = purpose === 'invite' ? config.auth.inviteDays * 86400000 : config.auth.resetMinutes * 60000;
  await repo.useTokensOf(userId, conn);
  await repo.insertToken({ id: t.hash, user_id: userId, purpose, expires_at: new Date(Date.now() + ms) }, conn);
  return `${config.publicUrl}/passwort/${t.value}`;
}

/** „Passwort vergessen“: immer dieselbe Antwort, Mail nur an aktive Konten */
async function requestReset(body) {
  const email = normEmail(body.email);
  if (!email || !mailer.isAddress(email)) throw new ValidationError({ email: 'Bitte eine gültige E-Mail-Adresse angeben.' });
  const u = await repo.findByEmail(email);
  if (!u || !u.is_active) return;
  // Eingeladene ohne Passwort bekommen wieder eine Einladung
  const purpose = u.has_password ? 'reset' : 'invite';
  const link = await createLink(u.id, purpose);
  try {
    await sendLinkMail(u, purpose, link);
  } catch (err) {
    console.error(`Mail zum Passwort an ${u.email} fehlgeschlagen:`, err.message);
  }
}

/** Gültiger Link → { user, token } oder null */
async function linkInfo(raw) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(String(raw || ''))) return null;
  const t = await repo.findToken(password.hashToken(raw));
  if (!t || t.used_at || new Date(t.expires_at) < new Date()) return null;
  const user = await repo.findById(t.user_id);
  if (!user || !user.is_active) return null;
  return { user, token: t };
}

function readNewPassword(body, user) {
  const pw = typeof body.password === 'string' ? body.password : '';
  const errors = {};
  const p = password.problem(pw, user);
  if (p) errors.password = p;
  else if (pw !== body.password2) errors.password2 = 'Die beiden Eingaben stimmen nicht überein.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return pw;
}

/** Passwort über einen Link setzen; beendet alle Sitzungen der Person → Benutzer */
async function setPasswordWithLink(raw, body) {
  const info = await linkInfo(raw);
  if (!info) throw new HttpError(404, 'Dieser Link ist ungültig oder abgelaufen. Bitte fordern Sie einen neuen an.');
  const pw = readNewPassword(body, info.user);
  const hash = await password.hash(pw);
  await withTransaction(async (conn) => {
    await repo.update(info.user.id, { password_hash: hash, password_changed_at: new Date(), failed_logins: 0, locked_until: null }, conn);
    await repo.useTokensOf(info.user.id, conn);
    await repo.deleteSessionsOf(info.user.id, null, conn);
  });
  return info.user;
}

/** Eigenes Passwort ändern; andere Sitzungen werden beendet */
async function changePassword(user, body, sessionId) {
  const ok = await password.verify(typeof body.current === 'string' ? body.current : '', await repo.passwordHash(user.id));
  if (!ok) throw new ValidationError({ current: 'Das bisherige Passwort stimmt nicht.' });
  const pw = readNewPassword(body, user);
  await repo.update(user.id, { password_hash: await password.hash(pw), password_changed_at: new Date() });
  await repo.deleteSessionsOf(user.id, sessionId);
}

/* ---------- Verwaltung der Benutzer:innen (nur Admins) ---------- */

/** Bereiche für das Formular: angemeldete Bereiche, mit Hinweis, wenn das Modul aus ist */
function areasForForm() {
  return access.list().map((a) => ({ ...a, moduleOn: !a.module || modules.isEnabled(a.module) }));
}

function readPermissions(body) {
  const out = {};
  for (const a of access.list()) {
    const v = body[`perm_${a.key}`];
    if (v === 'read' || v === 'write') out[a.key] = v;
  }
  return out;
}

function readUser(body) {
  const errors = {};
  const name = text(body.name);
  const email = normEmail(body.email);
  if (!name) errors.name = 'Bitte einen Namen angeben.';
  else if (name.length > 200) errors.name = 'Höchstens 200 Zeichen.';
  if (!email || !mailer.isAddress(email)) errors.email = 'Bitte eine gültige E-Mail-Adresse angeben.';
  return { values: { name, email, is_admin: body.is_admin === '1' }, permissions: readPermissions(body), errors };
}

/** → { user, link, mailError } */
async function createUser(body, admin) {
  const { values, permissions, errors } = readUser(body);
  if (!errors.email && (await repo.findByEmail(values.email))) errors.email = 'Diese E-Mail-Adresse ist schon vergeben.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const id = crypto.randomUUID();
  const link = await withTransaction(async (conn) => {
    await repo.insert(conn, { id, ...values, created_by_user_id: admin.id });
    await repo.setPermissions(conn, id, values.is_admin ? {} : permissions);
    return createLink(id, 'invite', conn);
  });
  const user = await repo.findById(id);
  let mailError = null;
  try {
    await sendLinkMail(user, 'invite', link);
  } catch (err) {
    mailError = err.message;
  }
  return { user, link, mailError };
}

async function getOr404(id) {
  const u = /^[0-9a-f-]{36}$/.test(String(id)) ? await repo.findById(id) : null;
  if (!u) throw new HttpError(404, 'Benutzer:in nicht gefunden');
  return u;
}

async function updateUser(id, body, admin) {
  const u = await getOr404(id);
  const { values, permissions, errors } = readUser(body);
  if (!errors.email && values.email !== u.email) {
    const other = await repo.findByEmail(values.email);
    if (other && other.id !== u.id) errors.email = 'Diese E-Mail-Adresse ist schon vergeben.';
  }
  if (u.is_admin && !values.is_admin) {
    if (u.id === admin.id) errors.is_admin = 'Die eigenen Admin-Rechte lassen sich nicht selbst entziehen.';
    else if (u.is_active && (await repo.activeAdminCount()) <= 1) errors.is_admin = 'Es muss mindestens ein aktiver Admin bleiben.';
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  await withTransaction(async (conn) => {
    await repo.update(u.id, values, conn);
    await repo.setPermissions(conn, u.id, values.is_admin ? {} : permissions);
    // Neue Adresse: offene Links galten der alten
    if (values.email !== u.email) await repo.useTokensOf(u.id, conn);
  });
}

async function setActive(id, active, admin) {
  const u = await getOr404(id);
  if (!active) {
    if (u.id === admin.id) throw new ValidationError({ user: 'Das eigene Konto lässt sich nicht deaktivieren.' });
    if (u.is_admin && u.is_active && (await repo.activeAdminCount()) <= 1) throw new ValidationError({ user: 'Es muss mindestens ein aktiver Admin bleiben.' });
  }
  await withTransaction(async (conn) => {
    await repo.update(u.id, { is_active: active ? 1 : 0, failed_logins: 0, locked_until: null }, conn);
    if (!active) {
      await repo.deleteSessionsOf(u.id, null, conn);
      await repo.useTokensOf(u.id, conn);
    }
  });
}

/** Einladung bzw. Link zum Zurücksetzen erneut senden → { link, mailError } */
async function sendLink(id) {
  const u = await getOr404(id);
  if (!u.is_active) throw new ValidationError({ user: 'Das Konto ist deaktiviert.' });
  const purpose = u.has_password ? 'reset' : 'invite';
  const link = await createLink(u.id, purpose);
  try {
    await sendLinkMail(u, purpose, link);
    return { link, mailError: null };
  } catch (err) {
    return { link, mailError: err.message };
  }
}

/** Alle Sitzungen einer Person beenden (z. B. Gerät verloren) */
async function endSessions(id) {
  await getOr404(id);
  await repo.deleteSessionsOf(id);
}

async function unlock(id) {
  await getOr404(id);
  await repo.update(id, { failed_logins: 0, locked_until: null });
}

/** Aufgabe: abgelaufene Sitzungen und alte Links entfernen */
async function purge() {
  await repo.purgeSessions(new Date(Date.now() - config.auth.sessionIdleHours * 3600000));
}

module.exports = {
  login, safeNext, requestReset, linkInfo, setPasswordWithLink, changePassword,
  areasForForm, createUser, updateUser, setActive, sendLink, endSessions, unlock, getOr404, purge,
  list: repo.list, permissions: repo.permissions, sessionsOf: repo.sessionsOf, findById: repo.findById,
};
