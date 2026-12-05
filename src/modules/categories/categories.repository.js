const db = require('../../db/pool');

// target.table und target.fk sind Bezeichner aus dem Code (geprüft in lib/targets.js), keine Eingaben.

const FIELDS = ['label', 'slug', 'badge_bg', 'badge_fg', 'sort_order', 'is_active'];

const countSql = (target) => `(SELECT COUNT(*) FROM \`${target.table}\` x WHERE x.category_id = c.id) AS usage_count`;
const withCount = (r) => ({ ...r, usage_count: Number(r.usage_count) });

async function list(target) {
  const [rows] = await db.query(
    `SELECT c.*, ${countSql(target)} FROM categories c WHERE c.entity_type = ? ORDER BY c.sort_order, c.label`,
    [target.type]
  );
  return rows.map(withCount);
}

async function find(target, id) {
  const [rows] = await db.query(
    `SELECT c.*, ${countSql(target)} FROM categories c WHERE c.id = ? AND c.entity_type = ?`, [id, target.type]);
  return rows[0] ? withCount(rows[0]) : null;
}

async function slugExists(target, slug, exceptId = null) {
  const [rows] = await db.query(
    'SELECT 1 FROM categories WHERE entity_type = ? AND slug = ? AND id <> ? LIMIT 1', [target.type, slug, exceptId || '']);
  return rows.length > 0;
}

async function nextSortOrder(target) {
  const [rows] = await db.query('SELECT COALESCE(MAX(sort_order), 0) + 10 AS n FROM categories WHERE entity_type = ?', [target.type]);
  return Number(rows[0].n);
}

async function insert(target, id, v, userId) {
  const cols = ['id', 'entity_type', ...FIELDS, 'created_by_user_id', 'updated_by_user_id'];
  await db.query(
    `INSERT INTO categories (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
    [id, target.type, ...FIELDS.map((f) => v[f]), userId, userId]
  );
}

async function update(target, id, v, userId) {
  await db.query(
    `UPDATE categories SET ${FIELDS.map((f) => `${f} = ?`).join(', ')}, updated_by_user_id = ? WHERE id = ? AND entity_type = ?`,
    [...FIELDS.map((f) => v[f]), userId, id, target.type]
  );
}

async function remove(target, id) {
  await db.query('DELETE FROM categories WHERE id = ? AND entity_type = ?', [id, target.type]);
}

/* ---------- Zuordnungen ---------- */

async function assignedIds(target, entityId) {
  const [rows] = await db.query(`SELECT category_id FROM \`${target.table}\` WHERE \`${target.fk}\` = ?`, [entityId]);
  return rows.map((r) => r.category_id);
}

async function setAssigned(conn, target, entityId, categoryIds) {
  await conn.query(`DELETE FROM \`${target.table}\` WHERE \`${target.fk}\` = ?`, [entityId]);
  if (!categoryIds.length) return;
  await conn.query(
    `INSERT INTO \`${target.table}\` (\`${target.fk}\`, category_id) VALUES ${categoryIds.map(() => '(?, ?)').join(', ')}`,
    categoryIds.flatMap((cid) => [entityId, cid])
  );
}

/** Aktive Kategorien je Eintrag, in Reihenfolge der Kategorien. */
async function activeFor(target, entityIds) {
  if (!entityIds.length) return [];
  const [rows] = await db.query(
    `SELECT x.\`${target.fk}\` AS entity_id, c.*
       FROM \`${target.table}\` x JOIN categories c ON c.id = x.category_id
      WHERE x.\`${target.fk}\` IN (?) AND c.is_active = 1
      ORDER BY c.sort_order, c.label`,
    [entityIds]
  );
  return rows;
}

/** IDs der Einträge mit mindestens einer der (aktiven) Kategorien. */
async function entityIdsWithAny(target, slugs) {
  if (!slugs.length) return [];
  const [rows] = await db.query(
    `SELECT DISTINCT x.\`${target.fk}\` AS entity_id
       FROM \`${target.table}\` x JOIN categories c ON c.id = x.category_id
      WHERE c.entity_type = ? AND c.is_active = 1 AND c.slug IN (?)`,
    [target.type, slugs]
  );
  return rows.map((r) => r.entity_id);
}

module.exports = {
  list, find, slugExists, nextSortOrder, insert, update, remove,
  assignedIds, setAssigned, activeFor, entityIdsWithAny,
};
