const db = require('../../db/pool');

// Spalten, die über das Formular gepflegt werden
const FIELDS = [
  'slug', 'title', 'summary', 'description', 'contact_email', 'contact_phone', 'reply_to_email',
  'default_days', 'default_start_time', 'default_end_time', 'default_capacity', 'default_waitlist_enabled',
  'default_registration_opens_before_minutes', 'default_registration_closes_before_minutes',
];

const BASE = `SELECT e.*, cu.name AS created_by_name, uu.name AS updated_by_name
  FROM events e
  LEFT JOIN users cu ON cu.id = e.created_by_user_id
  LEFT JOIN users uu ON uu.id = e.updated_by_user_id`;

async function list({ status } = {}) {
  const [rows] = status
    ? await db.query(`${BASE} WHERE e.status = ? ORDER BY e.updated_at DESC`, [status])
    : await db.query(`${BASE} ORDER BY e.updated_at DESC`);
  return rows;
}

async function listPublished() {
  const [rows] = await db.query(`${BASE} WHERE e.status = 'published' ORDER BY e.title`);
  return rows;
}

async function countByStatus() {
  const [rows] = await db.query('SELECT status, COUNT(*) AS n FROM events GROUP BY status');
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
}

async function findById(id) {
  const [rows] = await db.query(`${BASE} WHERE e.id = ?`, [id]);
  return rows[0] || null;
}

async function findPublishedBySlug(slug) {
  const [rows] = await db.query(`${BASE} WHERE e.slug = ? AND e.status = 'published'`, [slug]);
  return rows[0] || null;
}

async function slugExists(slug, exceptId = null) {
  const [rows] = await db.query('SELECT 1 FROM events WHERE slug = ? AND id <> ? LIMIT 1', [slug, exceptId || '']);
  return rows.length > 0;
}

async function insert(id, values, userId, conn = db) {
  const cols = ['id', ...FIELDS, 'created_by_user_id', 'updated_by_user_id'];
  const params = [id, ...FIELDS.map((f) => values[f]), userId, userId];
  await conn.query(`INSERT INTO events (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, params);
}

async function update(id, values, userId, conn = db) {
  const sets = FIELDS.map((f) => `${f} = ?`).join(', ');
  await conn.query(`UPDATE events SET ${sets}, updated_by_user_id = ? WHERE id = ?`, [
    ...FIELDS.map((f) => values[f]), userId, id,
  ]);
}

async function setStatus(id, status, userId) {
  await db.query('UPDATE events SET status = ?, updated_by_user_id = ? WHERE id = ?', [status, userId, id]);
}

/** Markiert die Veranstaltung als geändert, z. B. nach Änderungen an Bildern. */
async function touch(id, userId, conn = db) {
  await conn.query('UPDATE events SET updated_by_user_id = ?, updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?', [userId, id]);
}

module.exports = {
  FIELDS,
  list, listPublished, countByStatus, findById, findPublishedBySlug, slugExists, insert, update, setStatus, touch,
};
