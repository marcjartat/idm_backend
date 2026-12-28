const db = require('../../db/pool');

/* ---------- Zahlungsvorgänge ---------- */

async function insert(p, conn = db) {
  await conn.query(
    'INSERT INTO payments (id, order_id, provider, mode, status, amount_cents, currency, return_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [p.id, p.order_id, p.provider, p.mode || 'test', p.status || 'created', p.amount_cents, p.currency, p.return_url || null]);
}

/** Welche Positionen die Zahlung deckt. items: [{ order_item_id, amount_cents }] */
async function insertItems(paymentId, items, conn = db) {
  if (items.length) await conn.query('INSERT INTO payment_items (payment_id, order_item_id, amount_cents) VALUES ?', [items.map((i) => [paymentId, i.order_item_id, i.amount_cents])]);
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

async function forOrder(orderId) {
  const [rows] = await db.query('SELECT * FROM payments WHERE order_id = ? ORDER BY created_at', [orderId]);
  return rows;
}

/** Liste in der Verwaltung, mit Kunde und Nummer des Auftrags */
async function list({ status = null, limit = 300 } = {}) {
  const [rows] = await db.query(
    `SELECT p.*, od.number AS order_number, od.first_name, od.last_name, od.company
       FROM payments p JOIN orders od ON od.id = p.order_id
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

/** Erstattungen der Zahlungen eines Auftrags */
async function refundsForOrder(orderId, conn = db) {
  const [rows] = await conn.query(
    `SELECT r.*, p.provider, p.mode, COALESCE(p.provider_payment_id, p.provider_ref) AS payment_ref, u.name AS created_by_name
     FROM payment_refunds r JOIN payments p ON p.id = r.payment_id LEFT JOIN users u ON u.id = r.created_by_user_id
     WHERE p.order_id = ? ORDER BY r.created_at`, [orderId]);
  return rows;
}

module.exports = {
  insert, insertItems, update, findById, lock, findByRef, forOrder, list, countByStatus,
  insertRefund, updateRefund, lockRefund, refundsForOrder,
};
