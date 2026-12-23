const db = require('../../db/pool');

const COLS = 'u.id, u.name, u.email, u.is_active, u.is_admin, u.failed_logins, u.locked_until, u.last_login_at, u.password_changed_at, u.created_at, (u.password_hash IS NOT NULL) AS has_password';

/* ---------- Benutzer ---------- */

async function findById(id, conn = db) {
  const [rows] = await conn.query(`SELECT ${COLS} FROM users u WHERE u.id = ?`, [id]);
  return rows[0] || null;
}

/** Mit Passwort-Hash, nur für die Anmeldung */
async function findForLogin(email) {
  const [rows] = await db.query(`SELECT ${COLS}, u.password_hash FROM users u WHERE u.email = ?`, [email]);
  return rows[0] || null;
}

async function findByEmail(email, conn = db) {
  const [rows] = await conn.query(`SELECT ${COLS} FROM users u WHERE u.email = ?`, [email]);
  return rows[0] || null;
}

async function passwordHash(id) {
  const [rows] = await db.query('SELECT password_hash FROM users WHERE id = ?', [id]);
  return rows[0] ? rows[0].password_hash : null;
}

async function list() {
  const [rows] = await db.query(`SELECT ${COLS} FROM users u ORDER BY u.is_active DESC, u.name`);
  return rows;
}

async function insert(conn, u) {
  await conn.query('INSERT INTO users (id, name, email, is_admin, is_active, created_by_user_id) VALUES (?, ?, ?, ?, 1, ?)',
    [u.id, u.name, u.email, u.is_admin ? 1 : 0, u.created_by_user_id || null]);
}

const FIELDS = ['name', 'email', 'is_admin', 'is_active', 'password_hash', 'failed_logins', 'locked_until', 'last_login_at', 'password_changed_at'];

async function update(id, v, conn = db) {
  const keys = Object.keys(v).filter((k) => FIELDS.includes(k));
  if (!keys.length) return;
  await conn.query(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => v[k]), id]);
}

/** Fehlversuch zählen (atomar) → neuer Stand */
async function countFailure(id, lockAfter, lockMinutes) {
  await db.query(
    `UPDATE users SET failed_logins = failed_logins + 1,
       locked_until = IF(failed_logins >= ?, ? , locked_until) WHERE id = ?`,
    [lockAfter, new Date(Date.now() + lockMinutes * 60000), id]);
}

async function activeAdminCount(conn = db) {
  const [[r]] = await conn.query('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1 AND is_active = 1');
  return Number(r.n);
}

/* ---------- Merkzettel ---------- */

async function noteOf(userId) {
  const [rows] = await db.query('SELECT note FROM user_notes WHERE user_id = ?', [userId]);
  return rows[0] ? rows[0].note : '';
}

async function saveNote(userId, note) {
  await db.query('INSERT INTO user_notes (user_id, note) VALUES (?, ?) ON DUPLICATE KEY UPDATE note = VALUES(note)', [userId, note]);
}

/* ---------- Rechte ---------- */

/** → { area: level } */
async function permissions(userId, conn = db) {
  const [rows] = await conn.query('SELECT area, level FROM user_permissions WHERE user_id = ?', [userId]);
  return Object.fromEntries(rows.map((r) => [r.area, r.level]));
}

async function setPermissions(conn, userId, perms) {
  await conn.query('DELETE FROM user_permissions WHERE user_id = ?', [userId]);
  const rows = Object.entries(perms).filter(([, l]) => l === 'read' || l === 'write').map(([a, l]) => [userId, a, l]);
  if (rows.length) await conn.query('INSERT INTO user_permissions (user_id, area, level) VALUES ?', [rows]);
}

/* ---------- Sitzungen ---------- */

async function insertSession(s) {
  await db.query('INSERT INTO user_sessions (id, user_id, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?)',
    [s.id, s.user_id, s.expires_at, s.ip || null, s.user_agent ? String(s.user_agent).slice(0, 255) : null]);
}

async function findSession(id) {
  const [rows] = await db.query('SELECT * FROM user_sessions WHERE id = ?', [id]);
  return rows[0] || null;
}

async function touchSession(id) {
  await db.query('UPDATE user_sessions SET last_seen_at = ? WHERE id = ?', [new Date(), id]);
}

async function deleteSession(id) {
  await db.query('DELETE FROM user_sessions WHERE id = ?', [id]);
}

/** Alle Sitzungen einer Person beenden, optional außer einer */
async function deleteSessionsOf(userId, exceptId = null, conn = db) {
  await conn.query(`DELETE FROM user_sessions WHERE user_id = ?${exceptId ? ' AND id <> ?' : ''}`, exceptId ? [userId, exceptId] : [userId]);
}

async function sessionsOf(userId) {
  const [rows] = await db.query('SELECT id, created_at, last_seen_at, ip, user_agent FROM user_sessions WHERE user_id = ? ORDER BY last_seen_at DESC', [userId]);
  return rows;
}

async function purgeSessions(idleBefore) {
  await db.query('DELETE FROM user_sessions WHERE expires_at < ? OR last_seen_at < ?', [new Date(), idleBefore]);
  await db.query('DELETE FROM user_tokens WHERE expires_at < ? - INTERVAL 30 DAY', [new Date()]);
}

/* ---------- Links (Einladung, Passwort zurücksetzen) ---------- */

async function insertToken(t, conn = db) {
  await conn.query('INSERT INTO user_tokens (id, user_id, purpose, expires_at) VALUES (?, ?, ?, ?)', [t.id, t.user_id, t.purpose, t.expires_at]);
}

async function findToken(id) {
  const [rows] = await db.query('SELECT * FROM user_tokens WHERE id = ?', [id]);
  return rows[0] || null;
}

/** Offene Links einer Person ungültig machen (nach Verwendung oder bei neuem Link) */
async function useTokensOf(userId, conn = db) {
  await conn.query('UPDATE user_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL', [new Date(), userId]);
}

async function openInvite(userId) {
  const [rows] = await db.query("SELECT expires_at FROM user_tokens WHERE user_id = ? AND purpose = 'invite' AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1", [userId, new Date()]);
  return rows[0] || null;
}

module.exports = {
  noteOf, saveNote,
  findById, findForLogin, findByEmail, passwordHash, list, insert, update, countFailure, activeAdminCount,
  permissions, setPermissions,
  insertSession, findSession, touchSession, deleteSession, deleteSessionsOf, sessionsOf, purgeSessions,
  insertToken, findToken, useTokensOf, openInvite,
};
