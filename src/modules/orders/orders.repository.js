const db = require('../../db/pool');
const config = require('../../config');
const { nextNumber } = require('../../lib/numbers');

// Spalten, die ein Auftrag beim Anlegen bekommt (ohne id und total_cents: die Summe ergibt sich aus den Positionen)
const FIELDS = [
  'number', 'access_token', 'salutation', 'first_name', 'last_name', 'email', 'phone', 'company', 'street', 'postal_code', 'city',
  'country', 'vat_id', 'message', 'internal_note', 'user_id', 'currency', 'voucher_id', 'voucher_code', 'voucher_cents',
  'payment_method', 'payment_provider', 'payment_status', 'paid_at', 'terms_accepted_at', 'privacy_accepted_at', 'source', 'lang',
  'cart_id', 'pay_options',
];
// Ohne Angabe gilt die Vorgabe der Tabelle, NULL ist dort nicht erlaubt
const DEFAULTS = { voucher_cents: 0, payment_method: 'invoice', payment_status: 'none' };

/**
 * SQL: Position (oi) und Auftrag (od) zur Zeile eines Moduls, z. B. `FROM bookings b ${orders.join('b')}`.
 * Danach stehen Kunde, Nummer und Zahlung in od.*, der Betrag der Position in oi.total_cents.
 */
const join = (alias) => `JOIN order_items oi ON oi.id = ${alias}.id JOIN orders od ON od.id = oi.order_id`;

/**
 * SQL nach den Spalten des Auftrags: was in einem Auftrag mit mehreren Positionen (pay_options) an der Position anders ist.
 * Sie hat eine eigene Seite, und ein Wertgutschein gilt für den ganzen Auftrag, nicht für sie.
 */
const ITEM_COLS = 'COALESCE(oi.access_token, od.access_token) AS access_token, IF(od.pay_options IS NULL, od.voucher_cents, 0) AS voucher_cents';
/** SQL mit zwei Parametern (je der geheime Link): die Position zu ihrem eigenen Link bzw. dem ihres Auftrags */
const TOKEN_WHERE = '(oi.access_token = ? OR (od.access_token = ? AND od.pay_options IS NULL))';

/** Nächste Auftragsnummer, z. B. A-2026-00012: ein Nummernkreis je Jahr für alle Arten */
async function newNumber(conn) {
  const year = String(new Date().getFullYear());
  return `${config.orderNumberPrefix}-${year}-${String(await nextNumber(conn, 'order', year)).padStart(5, '0')}`;
}

/** Auftrag anlegen, in der Transaktion conn. Positionen kommen mit addItem dazu. */
async function create(conn, id, v) {
  await conn.query(`INSERT INTO orders (id, ${FIELDS.join(', ')}) VALUES (?, ${FIELDS.map(() => '?').join(', ')})`,
    [id, ...FIELDS.map((f) => (v[f] == null ? (f in DEFAULTS ? DEFAULTS[f] : null) : v[f]))]);
}

/** Summe des Auftrags aus den Positionen, ohne einzeln stornierte; NULL, solange ein Preis offen ist */
async function recalcTotal(conn, orderId) {
  const [[r]] = await conn.query('SELECT SUM(total_cents) AS total, COUNT(*) AS n, COUNT(total_cents) AS priced FROM order_items WHERE order_id = ? AND ended_at IS NULL', [orderId]);
  await conn.query('UPDATE orders SET total_cents = ? WHERE id = ?', [Number(r.n) === Number(r.priced) ? r.total : null, orderId]);
}

/** Position anlegen: { id (zugleich die id beim Modul), order_id, kind, label, total_cents, access_token? (eigene Seite) } */
async function addItem(conn, item) {
  const [[r]] = await conn.query('SELECT COALESCE(MAX(sort_order) + 1, 0) AS n FROM order_items WHERE order_id = ?', [item.order_id]);
  await conn.query('INSERT INTO order_items (id, order_id, kind, label, total_cents, access_token, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [item.id, item.order_id, item.kind, String(item.label).slice(0, 255), item.total_cents == null ? null : item.total_cents, item.access_token || null, r.n]);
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

/** Position einzeln beenden, der Auftrag läuft weiter: Sie zählt nicht mehr zur Summe */
async function endItem(conn, itemId) {
  await conn.query('UPDATE order_items SET ended_at = ? WHERE id = ?', [new Date(), itemId]);
  await recalcTotal(conn, await orderIdOf(conn, itemId));
}

const itemById = async (id) => (await db.query('SELECT * FROM order_items WHERE id = ?', [id]))[0];

/** Über den Link des Auftrags oder den einer seiner Positionen */
async function findByToken(token) {
  const [rows] = await db.query('SELECT * FROM orders WHERE access_token = ? OR id = (SELECT order_id FROM order_items WHERE access_token = ?)', [token, token]);
  return rows[0] || null;
}

/** Positionen mehrerer Aufträge, je Auftrag in ihrer Reihenfolge */
async function itemsOf(orderIds) {
  const [rows] = await db.query('SELECT * FROM order_items WHERE order_id IN (?) ORDER BY order_id, sort_order', [orderIds]);
  return rows;
}

/** Alle Aufträge, die mit diesem gemeinsam abgeschickt wurden, samt ihm selbst, in der Reihenfolge der Nummern */
async function siblings(order) {
  if (!order.cart_id) return [order];
  const [rows] = await db.query('SELECT * FROM orders WHERE cart_id = ? ORDER BY number', [order.cart_id]);
  return rows;
}

/** Auftrag für die Dauer der Transaktion sperren (z. B. gegen doppelte Rechnungen) */
async function lock(conn, id) {
  await conn.query('SELECT id FROM orders WHERE id = ? FOR UPDATE', [id]);
}

/** WHERE der Liste. filter: { kinds: [Arten], state: SQL-Bedingung zur Position oi, unpaid, q } */
function listWhere({ kinds, state = null, unpaid = false, q = null }) {
  const where = [`EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = od.id AND oi.kind IN (?)${state ? ` AND ${state}` : ''})`];
  const params = [kinds.length ? kinds : ['']];
  if (unpaid) where.push("od.payment_status = 'open' AND od.payment_method <> 'external'");
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    where.push(`(od.number LIKE ? OR od.email LIKE ? OR od.company LIKE ? OR CONCAT(od.first_name, ' ', od.last_name) LIKE ?
      OR EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = od.id AND oi.label LIKE ?))`);
    params.push(like, like, like, like, like);
  }
  return { sql: `WHERE ${where.join(' AND ')}`, params };
}

/** Aufträge, neueste zuerst */
async function list(filter, { limit, offset }) {
  const w = listWhere(filter);
  const [rows] = await db.query(`SELECT od.* FROM orders od ${w.sql} ORDER BY od.created_at DESC, od.number DESC LIMIT ? OFFSET ?`, [...w.params, limit, offset]);
  return rows;
}

async function count(filter) {
  const w = listWhere(filter);
  const [[r]] = await db.query(`SELECT COUNT(*) AS n FROM orders od ${w.sql}`, w.params);
  return Number(r.n);
}

module.exports = { itemById, ITEM_COLS, TOKEN_WHERE, endItem, siblings, FIELDS, join, newNumber, list, count, create, addItem, setItemTotal, orderIdOf, update, findById, findByToken, itemsFor, itemsOf, lock };
