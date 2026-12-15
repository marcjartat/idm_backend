const db = require('../../db/pool');

const DATE = (col) => `DATE_FORMAT(${col}, '%Y-%m-%d')`;
const COLS = `v.*, ${DATE('v.valid_from')} AS valid_from, ${DATE('v.valid_until')} AS valid_until,
  cu.name AS created_by_name, uu.name AS updated_by_name`;
const FROM = 'FROM vouchers v LEFT JOIN users cu ON cu.id = v.created_by_user_id LEFT JOIN users uu ON uu.id = v.updated_by_user_id';
// Buchungen, die einen Rabattcode „verbrauchen“ (stornierte, abgelehnte und verfallene zählen nicht)
const USING = "b.status NOT IN ('cancelled', 'declined', 'expired')";

const norm = (r) => (r ? { ...r, discount_percent: r.discount_percent == null ? null : Number(r.discount_percent) } : null);

async function findById(id, conn = db) {
  const [rows] = await conn.query(`SELECT ${COLS} ${FROM} WHERE v.id = ?`, [id]);
  return norm(rows[0]);
}

/** Nach Code (Vergleichsform); lock: Zeile für die Transaktion sperren */
async function findByKey(key, conn = db, { lock = false } = {}) {
  const [rows] = await conn.query(
    `SELECT v.*, ${DATE('v.valid_from')} AS valid_from, ${DATE('v.valid_until')} AS valid_until FROM vouchers v WHERE v.code_key = ?${lock ? ' FOR UPDATE' : ''}`, [key]);
  return norm(rows[0]);
}

async function lock(conn, id) {
  const [rows] = await conn.query(
    `SELECT v.*, ${DATE('v.valid_from')} AS valid_from, ${DATE('v.valid_until')} AS valid_until FROM vouchers v WHERE v.id = ? FOR UPDATE`, [id]);
  return norm(rows[0]);
}

const keyExists = async (key, conn = db) => {
  const [rows] = await conn.query('SELECT 1 FROM vouchers WHERE code_key = ?', [key]);
  return rows.length > 0;
};

/**
 * Liste, neueste zuerst. Filter: kind, q (Code, Serie, Name, E-Mail, Notiz), batch, state
 * (active, blocked, expired, used_up), today (für state)
 */
async function list({ kind = null, q = null, batch = null, state = null, today, limit = 500 } = {}) {
  const where = [];
  const params = [];
  if (kind) { where.push('v.kind = ?'); params.push(kind); }
  if (batch) { where.push('v.batch = ?'); params.push(batch); }
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
    where.push('(v.code LIKE ? OR v.code_key LIKE ? OR v.batch LIKE ? OR v.recipient_name LIKE ? OR v.recipient_email LIKE ? OR v.note LIKE ?)');
    params.push(like, `%${q.toUpperCase().replace(/[^A-Z0-9]/g, '')}%`, like, like, like, like);
  }
  const uses = `(SELECT COUNT(*) FROM bookings b WHERE b.voucher_id = v.id AND ${USING})`;
  if (state === 'blocked') where.push('v.blocked_at IS NOT NULL');
  else if (state === 'expired') { where.push('v.blocked_at IS NULL AND v.valid_until < ?'); params.push(today); }
  else if (state === 'used_up') {
    where.push(`v.blocked_at IS NULL AND ((v.kind = 'value' AND v.balance_cents <= 0) OR (v.kind = 'discount' AND v.max_uses IS NOT NULL AND ${uses} >= v.max_uses))`);
  } else if (state === 'active') {
    where.push(`v.blocked_at IS NULL AND (v.valid_until IS NULL OR v.valid_until >= ?)
      AND ((v.kind = 'value' AND v.balance_cents > 0) OR (v.kind = 'discount' AND (v.max_uses IS NULL OR ${uses} < v.max_uses)))`);
    params.push(today);
  }
  const [rows] = await db.query(
    `SELECT ${COLS}, ${uses} AS uses ${FROM} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY v.created_at DESC, v.code LIMIT ?`, [...params, limit]);
  return rows.map((r) => ({ ...norm(r), uses: Number(r.uses) }));
}

/** Serien mit Anzahl, für den Filter */
async function batches() {
  const [rows] = await db.query('SELECT batch, COUNT(*) AS n FROM vouchers WHERE batch IS NOT NULL GROUP BY batch ORDER BY MAX(created_at) DESC');
  return rows.map((r) => ({ batch: r.batch, n: Number(r.n) }));
}

const FIELDS = [
  'kind', 'code', 'code_key', 'batch', 'note', 'initial_cents', 'balance_cents', 'discount_percent', 'discount_cents',
  'valid_from', 'valid_until', 'max_uses', 'max_uses_per_email', 'min_total_cents',
  'recipient_name', 'recipient_email', 'dedication', 'lang',
];
// Nach dem Anlegen änderbar (Code, Art und Guthaben nicht)
const EDITABLE = ['batch', 'note', 'discount_percent', 'discount_cents', 'valid_from', 'valid_until', 'max_uses', 'max_uses_per_email',
  'min_total_cents', 'recipient_name', 'recipient_email', 'dedication', 'lang'];

async function insert(conn, id, v, userId) {
  const cols = ['id', ...FIELDS, 'created_by_user_id', 'updated_by_user_id'];
  await conn.query(`INSERT INTO vouchers (${cols.join(', ')}) VALUES (?)`,
    [[id, ...FIELDS.map((f) => (v[f] === undefined ? null : v[f])), userId, userId]]);
}

async function update(conn, id, v, userId) {
  const keys = Object.keys(v).filter((k) => EDITABLE.includes(k) || ['blocked_at', 'sent_at', 'balance_cents'].includes(k));
  if (!keys.length) return;
  await conn.query(`UPDATE vouchers SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_by_user_id = COALESCE(?, updated_by_user_id) WHERE id = ?`,
    [...keys.map((k) => v[k]), userId || null, id]);
}

async function remove(conn, id) {
  await conn.query('DELETE FROM vouchers WHERE id = ?', [id]);
}

/* ---------- Einschränkungen ---------- */

/** { event: [ids], category: [ids] } */
async function scopes(id, conn = db) {
  const [rows] = await conn.query('SELECT target, target_id FROM voucher_scopes WHERE voucher_id = ?', [id]);
  return { event: rows.filter((r) => r.target === 'event').map((r) => r.target_id), category: rows.filter((r) => r.target === 'category').map((r) => r.target_id) };
}

async function setScopes(conn, id, { event = [], category = [] }) {
  await conn.query('DELETE FROM voucher_scopes WHERE voucher_id = ?', [id]);
  const rows = [...event.map((x) => [id, 'event', x]), ...category.map((x) => [id, 'category', x])];
  if (rows.length) await conn.query('INSERT INTO voucher_scopes (voucher_id, target, target_id) VALUES ?', [rows]);
}

async function eventCategoryIds(eventId, conn = db) {
  const [rows] = await conn.query('SELECT category_id FROM event_categories WHERE event_id = ?', [eventId]);
  return rows.map((r) => r.category_id);
}

/* ---------- Verwendung ---------- */

/** Buchungen, die den Code gerade nutzen, insgesamt bzw. mit dieser E-Mail-Adresse */
async function uses(id, { email = null, conn = db } = {}) {
  const [[r]] = await conn.query(
    `SELECT COUNT(*) AS n, COALESCE(SUM(LOWER(b.email) = ?), 0) AS by_email FROM bookings b WHERE b.voucher_id = ? AND ${USING}`,
    [email ? email.toLowerCase() : '', id]);
  return { total: Number(r.n), byEmail: Number(r.by_email) };
}

/** Alle Buchungen mit diesem Code (auch stornierte) */
async function bookingsFor(id) {
  const [rows] = await db.query(
    `SELECT b.id, b.number, b.status, b.first_name, b.last_name, b.email, b.total_cents, b.voucher_cents, b.created_at, e.title AS event_title,
       (SELECT COALESCE(-SUM(i.total_cents), 0) FROM booking_items i WHERE i.booking_id = b.id AND i.kind = 'discount') AS discount_cents
     FROM bookings b JOIN events e ON e.id = b.event_id WHERE b.voucher_id = ? ORDER BY b.created_at DESC`, [id]);
  return rows.map((r) => ({ ...r, discount_cents: Number(r.discount_cents) }));
}

/* ---------- Kontobuch ---------- */

async function addTransaction(conn, t) {
  await conn.query(
    `INSERT INTO voucher_transactions (id, voucher_id, booking_id, type, amount_cents, balance_after, note, created_by_user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [t.id, t.voucher_id, t.booking_id || null, t.type, t.amount_cents, t.balance_after, t.note || null, t.user_id || null]);
}

async function transactions(id) {
  const [rows] = await db.query(
    `SELECT t.*, b.number AS booking_number, u.name AS user_name FROM voucher_transactions t
       LEFT JOIN bookings b ON b.id = t.booking_id LEFT JOIN users u ON u.id = t.created_by_user_id
      WHERE t.voucher_id = ? ORDER BY t.created_at DESC, t.id`, [id]);
  return rows;
}

/* ---------- Einstellungen ---------- */

async function settings() {
  const [[r]] = await db.query('SELECT * FROM voucher_settings WHERE id = 1');
  return r || { valid_years: null, extend_days: 90, redeem_url: null, pdf_note: null };
}

const SETTING_FIELDS = ['valid_years', 'extend_days', 'redeem_url', 'pdf_note'];

async function saveSettings(v, userId) {
  await db.query(
    `INSERT INTO voucher_settings (id, ${SETTING_FIELDS.join(', ')}, updated_by_user_id) VALUES (1, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE ${SETTING_FIELDS.map((k) => `${k} = VALUES(${k})`).join(', ')}, updated_by_user_id = VALUES(updated_by_user_id)`,
    [...SETTING_FIELDS.map((k) => (v[k] === undefined ? null : v[k])), userId]);
}

module.exports = {
  findById, findByKey, lock, keyExists, list, batches, insert, update, remove, scopes, setScopes, eventCategoryIds,
  uses, bookingsFor, addTransaction, transactions, settings, saveSettings,
};
