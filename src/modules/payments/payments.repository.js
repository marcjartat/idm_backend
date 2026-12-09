const db = require('../../db/pool');

/* ---------- Zahlungsvorgänge ---------- */

async function insert(p, conn = db) {
  await conn.query(
    'INSERT INTO payments (id, booking_id, provider, mode, status, amount_cents, currency, return_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [p.id, p.booking_id, p.provider, p.mode || 'test', p.status || 'created', p.amount_cents, p.currency, p.return_url || null]);
}

const FIELDS = ['status', 'provider_ref', 'provider_payment_id', 'provider_status', 'checkout_url', 'last_error', 'paid_at', 'refunded_cents'];

async function update(id, v, conn = db) {
  const keys = Object.keys(v).filter((k) => FIELDS.includes(k));
  if (!keys.length) return;
  await conn.query(`UPDATE payments SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => v[k]), id]);
}

async function findById(id, conn = db) {
  const [rows] = await conn.query('SELECT * FROM payments WHERE id = ?', [id]);
  return rows[0] || null;
}

/** Zeile sperren (gegen doppelte Verarbeitung von Rückkehr und Webhook) */
async function lock(conn, id) {
  const [rows] = await conn.query('SELECT * FROM payments WHERE id = ? FOR UPDATE', [id]);
  return rows[0] || null;
}

async function findByRef(provider, ref) {
  const [rows] = await db.query('SELECT * FROM payments WHERE provider = ? AND (provider_ref = ? OR provider_payment_id = ?) ORDER BY created_at DESC LIMIT 1', [provider, ref, ref]);
  return rows[0] || null;
}

async function forBooking(bookingId) {
  const [rows] = await db.query('SELECT * FROM payments WHERE booking_id = ? ORDER BY created_at', [bookingId]);
  return rows;
}

/** Liste in der Verwaltung, mit Buchung */
async function list({ status = null, limit = 300 } = {}) {
  const [rows] = await db.query(
    `SELECT p.*, b.number AS booking_number, b.first_name, b.last_name, b.company, e.title AS event_title
       FROM payments p JOIN bookings b ON b.id = p.booking_id
       JOIN event_occurrences o ON o.id = b.occurrence_id JOIN events e ON e.id = o.event_id
      ${status ? 'WHERE p.status = ?' : ''} ORDER BY p.created_at DESC LIMIT ?`, status ? [status, limit] : [limit]);
  return rows;
}

async function countByStatus() {
  const [rows] = await db.query('SELECT status, COUNT(*) AS n FROM payments GROUP BY status');
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
}

/* ---------- Erstattungen ---------- */

async function insertRefund(r, conn = db) {
  await conn.query('INSERT INTO payment_refunds (id, payment_id, amount_cents, created_by_user_id) VALUES (?, ?, ?, ?)',
    [r.id, r.payment_id, r.amount_cents, r.created_by_user_id || null]);
}

async function updateRefund(id, v, conn = db) {
  const keys = Object.keys(v).filter((k) => ['status', 'provider_ref', 'last_error'].includes(k));
  if (keys.length) await conn.query(`UPDATE payment_refunds SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => v[k]), id]);
}

async function lockRefund(conn, id) {
  const [rows] = await conn.query('SELECT * FROM payment_refunds WHERE id = ? FOR UPDATE', [id]);
  return rows[0] || null;
}

/** Erstattungen der Zahlungen einer Buchung */
async function refundsForBooking(bookingId, conn = db) {
  const [rows] = await conn.query(
    `SELECT r.*, p.provider, p.mode, COALESCE(p.provider_payment_id, p.provider_ref) AS payment_ref, u.name AS created_by_name
     FROM payment_refunds r JOIN payments p ON p.id = r.payment_id LEFT JOIN users u ON u.id = r.created_by_user_id
     WHERE p.booking_id = ? ORDER BY r.created_at`, [bookingId]);
  return rows;
}

module.exports = {
  insert, update, findById, lock, findByRef, forBooking, list, countByStatus,
  insertRefund, updateRefund, lockRefund, refundsForBooking,
};
