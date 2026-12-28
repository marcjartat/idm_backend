const db = require('../../db/pool');

/* ---------- Ortsarten ---------- */

async function listTypes({ activeOnly = false } = {}) {
  const [rows] = await db.query(
    `SELECT t.*, (SELECT COUNT(*) FROM locations l WHERE l.type_id = t.id) AS location_count
       FROM location_types t ${activeOnly ? 'WHERE t.is_active = 1' : ''}
      ORDER BY t.sort_order, t.label`
  );
  return rows.map((r) => ({ ...r, location_count: Number(r.location_count) }));
}

async function findType(id) {
  const [rows] = await db.query(
    `SELECT t.*, (SELECT COUNT(*) FROM locations l WHERE l.type_id = t.id) AS location_count
       FROM location_types t WHERE t.id = ?`, [id]);
  return rows[0] ? { ...rows[0], location_count: Number(rows[0].location_count) } : null;
}

async function typeKeyExists(key) {
  const [rows] = await db.query('SELECT 1 FROM location_types WHERE type_key = ? LIMIT 1', [key]);
  return rows.length > 0;
}

async function nextTypeSortOrder() {
  const [rows] = await db.query('SELECT COALESCE(MAX(sort_order), 0) + 10 AS n FROM location_types');
  return Number(rows[0].n);
}

async function insertType(id, v) {
  await db.query(
    `INSERT INTO location_types (id, type_key, label, requires_parent, is_online, sort_order, is_active)
     VALUES (?, ?, ?, ?, ?, ?, 1)`,
    [id, v.type_key, v.label, v.requires_parent, v.is_online, v.sort_order]
  );
}

async function updateType(id, v) {
  await db.query(
    'UPDATE location_types SET label = ?, requires_parent = ?, is_online = ?, sort_order = ?, is_active = ? WHERE id = ?',
    [v.label, v.requires_parent, v.is_online, v.sort_order, v.is_active, id]
  );
}

async function deleteType(id) {
  await db.query('DELETE FROM location_types WHERE id = ?', [id]);
}

/* ---------- Orte ---------- */

const FIELDS = [
  'type_id', 'parent_id', 'name', 'street', 'postal_code', 'city', 'country_code',
  'timezone', 'directions', 'capacity', 'area_sqm', 'length_m', 'width_m', 'height_m', 'badge_bg', 'badge_fg', 'online_url', 'is_active',
];

/**
 * Alle Orte mit Ortsart. Der Baum wird im Code gebaut: Orte sind wenige,
 * und Vererbung und Pfade brauchen ohnehin die ganze Kette.
 */
async function listAll() {
  const [rows] = await db.query(
    `SELECT l.*, t.type_key, t.label AS type_label, t.is_online, t.requires_parent,
            cu.name AS created_by_name, uu.name AS updated_by_name
       FROM locations l
       JOIN location_types t ON t.id = l.type_id
       LEFT JOIN users cu ON cu.id = l.created_by_user_id
       LEFT JOIN users uu ON uu.id = l.updated_by_user_id
      ORDER BY t.sort_order, l.name`
  );
  return rows;
}

async function insert(conn, id, v, userId) {
  const cols = ['id', ...FIELDS, 'created_by_user_id', 'updated_by_user_id'];
  await conn.query(
    `INSERT INTO locations (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
    [id, ...FIELDS.map((f) => v[f]), userId, userId]
  );
}

async function update(conn, id, v, userId) {
  await conn.query(
    `UPDATE locations SET ${FIELDS.map((f) => `${f} = ?`).join(', ')}, updated_by_user_id = ?,
            updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?`,
    [...FIELDS.map((f) => v[f]), userId, id]
  );
}

/** Nur den übergeordneten Ort ändern */
async function setParent(conn, id, parentId, userId) {
  await conn.query('UPDATE locations SET parent_id = ?, updated_by_user_id = ?, updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?', [parentId, userId, id]);
}

async function remove(id) {
  await db.query('DELETE FROM locations WHERE id = ?', [id]);
}

module.exports = {
  listTypes, findType, typeKeyExists, nextTypeSortOrder, insertType, updateType, deleteType,
  listAll, insert, update, setParent, remove,
};
