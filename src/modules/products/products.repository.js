const db = require('../../db/pool');

const FIELDS = ['group_id', 'name', 'text', 'kind', 'stock', 'booking_mode', 'sell_single', 'counting', 'max_quantity', 'is_active', 'sort_order'];
const COLUMNS = ['event_id', 'occurrence_id', 'location_id', 'combination_id'];

const hydrate = (r) => ({ ...r, is_active: !!r.is_active, sell_single: !!r.sell_single });

/* ---------- Produkte ---------- */

/** Alle oder bestimmte, nach Gruppe und Reihenfolge */
async function list({ ids = null, active = false } = {}) {
  if (ids && !ids.length) return [];
  const [rows] = await db.query(
    `SELECT p.*, g.label AS group_label, g.label_tr AS group_label_tr, (SELECT COUNT(*) FROM product_offers o WHERE o.product_id = p.id AND o.mode <> 'none') AS offer_count
       FROM products p LEFT JOIN product_groups g ON g.id = p.group_id
      WHERE 1 = 1 ${ids ? 'AND p.id IN (?)' : ''} ${active ? 'AND p.is_active = 1' : ''}
      ORDER BY g.id IS NULL, g.sort_order, g.label, p.sort_order, p.name`, ids ? [ids] : []);
  return rows.map(hydrate);
}

async function find(id) {
  const [rows] = await db.query(
    `SELECT p.*, cu.name AS created_by_name, uu.name AS updated_by_name, (SELECT COUNT(*) FROM order_addons a WHERE a.product_id = p.id) + (SELECT COUNT(*) FROM product_sales s WHERE s.product_id = p.id) AS usage_count
       FROM products p LEFT JOIN users cu ON cu.id = p.created_by_user_id LEFT JOIN users uu ON uu.id = p.updated_by_user_id WHERE p.id = ?`, [id]);
  return rows[0] ? hydrate(rows[0]) : null;
}

async function insert(conn, id, v, userId) {
  await conn.query('INSERT INTO products SET ?', [{ id, ...Object.fromEntries(FIELDS.map((f) => [f, v[f]])), created_by_user_id: userId, updated_by_user_id: userId }]);
}
async function update(conn, id, v, userId) {
  await conn.query('UPDATE products SET ? WHERE id = ?', [{ ...Object.fromEntries(FIELDS.map((f) => [f, v[f]])), updated_by_user_id: userId }, id]);
}
const remove = (id) => db.query('DELETE FROM products WHERE id = ?', [id]);
const setImage = (id, fileId, userId) => db.query('UPDATE products SET image_file_id = ?, updated_by_user_id = ? WHERE id = ?', [fileId, userId, id]);
async function nextSort() {
  const [[r]] = await db.query('SELECT COALESCE(MAX(sort_order), 0) + 10 AS n FROM products');
  return Number(r.n);
}

/* ---------- Einzelverkauf: Einstellung ---------- */

async function settings() {
  const [[r]] = await db.query('SELECT * FROM product_settings WHERE id = 1');
  return r || { payment_options: 'invoice' };
}
const saveSettings = (v, userId) => db.query('INSERT INTO product_settings SET id = 1, ? ON DUPLICATE KEY UPDATE ?', [{ ...v, updated_by_user_id: userId }, { ...v, updated_by_user_id: userId }]);

/* ---------- Gruppen ---------- */

async function groups() {
  const [rows] = await db.query('SELECT g.*, (SELECT COUNT(*) FROM products p WHERE p.group_id = g.id) AS n FROM product_groups g ORDER BY g.sort_order, g.label');
  return rows.map((g) => ({ ...g, n: Number(g.n) }));
}
const saveGroup = (id, v) => db.query('INSERT INTO product_groups (id, label, label_tr, sort_order) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE label = VALUES(label), label_tr = VALUES(label_tr), sort_order = VALUES(sort_order)', [id, v.label, v.label_tr, v.sort_order]);
const removeGroup = (id) => db.query('DELETE FROM product_groups WHERE id = ?', [id]);

/* ---------- Wo angeboten ---------- */

const column = (c) => { if (!COLUMNS.includes(c)) throw new Error(`Unbekannte Spalte ${c}`); return c; };

/** Zuordnungen zu Orten der Verwendung. levels: [{ column, id }] → Zeilen mit level (Stelle in der Liste) */
async function offersAt(levels, conn = db) {
  if (!levels.length) return [];
  const [rows] = await conn.query(`SELECT * FROM product_offers WHERE ${levels.map((l) => `${column(l.column)} = ?`).join(' OR ')} ORDER BY sort_order`, levels.map((l) => l.id));
  return rows.map((r) => ({ ...r, level: levels.findIndex((l) => r[l.column] === l.id) }));
}

async function saveOffers(conn, col, id, rows) {
  await conn.query(`DELETE FROM product_offers WHERE ${column(col)} = ?`, [id]);
  if (rows.length) {
    await conn.query(`INSERT INTO product_offers (id, product_id, ${col}, mode, per, until_days, sort_order) VALUES ?`,
      [rows.map((r, i) => [require('crypto').randomUUID(), r.product_id, id, r.mode, r.per, r.until_days, i])]);
  }
}

const copyOffers = (conn, col, fromId, toId) => conn.query(
  `INSERT INTO product_offers (id, product_id, ${column(col)}, mode, per, until_days, sort_order)
   SELECT UUID(), product_id, ?, mode, per, until_days, sort_order FROM product_offers WHERE ${col} = ?`, [toId, fromId]);

/** Für die Seite eines Produkts: wo es angeboten wird */
async function offersOf(productId) {
  const [rows] = await db.query(
    `SELECT o.*, COALESCE(e.title, e2.title) AS event_title, l.name AS location_name, c.name AS combination_name, DATE_FORMAT(oc.first_date, '%Y-%m-%d') AS first_date, DATE_FORMAT(oc.last_date, '%Y-%m-%d') AS last_date
       FROM product_offers o LEFT JOIN events e ON e.id = o.event_id LEFT JOIN event_occurrences oc ON oc.id = o.occurrence_id LEFT JOIN events e2 ON e2.id = oc.event_id
       LEFT JOIN locations l ON l.id = o.location_id LEFT JOIN room_combinations c ON c.id = o.combination_id
      WHERE o.product_id = ? ORDER BY event_title, oc.first_date, l.name, c.name`, [productId]);
  return rows;
}

module.exports = { settings, saveSettings, list, find, insert, update, remove, setImage, nextSort, groups, saveGroup, removeGroup, offersAt, saveOffers, copyOffers, offersOf };
