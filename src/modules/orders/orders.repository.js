const db = require('../../db/pool');

// Spalten, die ein Auftrag beim Anlegen bekommt (ohne id und total_cents: die Summe ergibt sich aus den Positionen)
const FIELDS = [
  'number', 'access_token', 'salutation', 'first_name', 'last_name', 'email', 'phone', 'company', 'street', 'postal_code', 'city',
  'country', 'vat_id', 'message', 'internal_note', 'user_id', 'currency', 'voucher_id', 'voucher_code', 'voucher_cents',
  'payment_method', 'payment_provider', 'payment_status', 'paid_at', 'terms_accepted_at', 'privacy_accepted_at', 'source', 'lang',
];
// Ohne Angabe gilt die Vorgabe der Tabelle, NULL ist dort nicht erlaubt
const DEFAULTS = { voucher_cents: 0, payment_method: 'invoice', payment_status: 'none' };

/**
 * SQL: Position (oi) und Auftrag (od) zur Zeile eines Moduls, z. B. `FROM bookings b ${orders.join('b')}`.
 * Danach stehen Kunde, Nummer und Zahlung in od.*, der Betrag der Position in oi.total_cents.
 */
const join = (alias) => `JOIN order_items oi ON oi.id = ${alias}.id JOIN orders od ON od.id = oi.order_id`;

/** Auftrag anlegen, in der Transaktion conn. Positionen kommen mit addItem dazu. */
async function create(conn, id, v) {
  await conn.query(`INSERT INTO orders (id, ${FIELDS.join(', ')}) VALUES (?, ${FIELDS.map(() => '?').join(', ')})`,
    [id, ...FIELDS.map((f) => (v[f] == null ? (f in DEFAULTS ? DEFAULTS[f] : null) : v[f]))]);
}

/** Summe des Auftrags aus den Positionen; NULL, solange ein Preis offen ist */
async function recalcTotal(conn, orderId) {
  const [[r]] = await conn.query('SELECT SUM(total_cents) AS total, COUNT(*) AS n, COUNT(total_cents) AS priced FROM order_items WHERE order_id = ?', [orderId]);
  await conn.query('UPDATE orders SET total_cents = ? WHERE id = ?', [Number(r.n) === Number(r.priced) ? r.total : null, orderId]);
}

/** Position anlegen: { id (zugleich die id beim Modul), order_id, kind, label, total_cents } */
async function addItem(conn, item) {
  const [[r]] = await conn.query('SELECT COALESCE(MAX(sort_order) + 1, 0) AS n FROM order_items WHERE order_id = ?', [item.order_id]);
  await conn.query('INSERT INTO order_items (id, order_id, kind, label, total_cents, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
    [item.id, item.order_id, item.kind, String(item.label).slice(0, 255), item.total_cents == null ? null : item.total_cents, r.n]);
  await recalcTotal(conn, item.order_id);
}

async function orderIdOf(conn, itemId) {
  const [[r]] = await conn.query('SELECT order_id FROM order_items WHERE id = ?', [itemId]);
  return r ? r.order_id : null;
}

/** Betrag einer Position ändern, die Summe des Auftrags zieht nach */
async function setItemTotal(conn, itemId, cents) {
  await conn.query('UPDATE order_items SET total_cents = ? WHERE id = ?', [cents, itemId]);
  await recalcTotal(conn, await orderIdOf(conn, itemId));
}

/** Einzelne Spalten ändern (nur FIELDS); hält auch fest, wer zuletzt geändert hat */
async function update(conn, id, v, userId) {
  const keys = Object.keys(v);
  await conn.query(`UPDATE orders SET ${keys.map((k) => `\`${k}\` = ?, `).join('')}updated_by_user_id = ?, updated_at = ? WHERE id = ?`,
    [...keys.map((k) => v[k]), userId, new Date(), id]);
}

async function findById(id, conn = db) {
  const [rows] = await conn.query('SELECT * FROM orders WHERE id = ?', [id]);
  return rows[0] || null;
}

async function itemsFor(orderId, conn = db) {
  const [rows] = await conn.query('SELECT * FROM order_items WHERE order_id = ? ORDER BY sort_order', [orderId]);
  return rows;
}

async function findByToken(token) {
  const [rows] = await db.query('SELECT * FROM orders WHERE access_token = ?', [token]);
  return rows[0] || null;
}

/** Positionen mehrerer Aufträge, je Auftrag in ihrer Reihenfolge */
async function itemsOf(orderIds) {
  const [rows] = await db.query('SELECT * FROM order_items WHERE order_id IN (?) ORDER BY order_id, sort_order', [orderIds]);
  return rows;
}

/** Auftrag für die Dauer der Transaktion sperren (z. B. gegen doppelte Rechnungen) */
async function lock(conn, id) {
  await conn.query('SELECT id FROM orders WHERE id = ? FOR UPDATE', [id]);
}

module.exports = { FIELDS, join, create, addItem, setItemTotal, orderIdOf, update, findById, findByToken, itemsFor, itemsOf, lock };
