const db = require('../../db/pool');

// Tabellennamen (list.table, list.fk, list.settings) sind Bezeichner aus dem Code
// (geprüft in lib/targets.js bzw. index.js), keine Eingaben.
// "list" ist ein Ziel oder dessen children: { table, fk, settings }.

/* ---------- Preisgruppen ---------- */

const GROUP_FIELDS = ['label', 'slug', 'description', 'sort_order', 'is_active'];

async function listGroups() {
  const [rows] = await db.query('SELECT * FROM price_groups ORDER BY sort_order, label');
  return rows;
}

async function findGroup(id) {
  const [rows] = await db.query('SELECT * FROM price_groups WHERE id = ?', [id]);
  return rows[0] || null;
}

async function groupSlugExists(slug, exceptId = null) {
  const [rows] = await db.query('SELECT 1 FROM price_groups WHERE slug = ? AND id <> ? LIMIT 1', [slug, exceptId || '']);
  return rows.length > 0;
}

async function nextGroupSortOrder() {
  const [rows] = await db.query('SELECT COALESCE(MAX(sort_order), 0) + 10 AS n FROM price_groups');
  return Number(rows[0].n);
}

async function insertGroup(id, v, userId) {
  const cols = ['id', ...GROUP_FIELDS, 'created_by_user_id', 'updated_by_user_id'];
  await db.query(`INSERT INTO price_groups (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
    [id, ...GROUP_FIELDS.map((f) => v[f]), userId, userId]);
}

async function updateGroup(id, v, userId) {
  await db.query(`UPDATE price_groups SET ${GROUP_FIELDS.map((f) => `${f} = ?`).join(', ')}, updated_by_user_id = ? WHERE id = ?`,
    [...GROUP_FIELDS.map((f) => v[f]), userId, id]);
}

async function removeGroup(id) {
  await db.query('DELETE FROM price_groups WHERE id = ?', [id]);
}

/** Anzahl Preiszeilen je Gruppe über alle Preislisten: { groupId: n } */
async function groupUsage(lists) {
  if (!lists.length) return {};
  const [rows] = await db.query(
    `SELECT price_group_id, COUNT(*) AS n FROM (${lists.map((l) => `SELECT price_group_id FROM \`${l.table}\``).join(' UNION ALL ')}) x
      GROUP BY price_group_id`);
  return Object.fromEntries(rows.map((r) => [r.price_group_id, Number(r.n)]));
}

/* ---------- Preislisten ---------- */

const ROW_FIELDS = [
  'price_group_id', 'unit', 'amount_cents', 'tax_rate', 'is_public', 'is_from', 'location_id',
  'booking_from', 'booking_until', 'booking_until_days', 'date_from', 'date_until', 'note', 'note_tr',
];

/** { entityId: { mode, display } } für Einträge mit eigener Preisart */
async function settingsFor(list, ids) {
  if (!ids.length) return {};
  const [rows] = await db.query(
    `SELECT \`${list.fk}\` AS entity_id, mode, display FROM \`${list.settings}\` WHERE \`${list.fk}\` IN (?)`, [ids]);
  return Object.fromEntries(rows.map((r) => [r.entity_id, { mode: r.mode, display: r.display }]));
}

/** Preiszeilen samt Gruppe, nach Eintrag und Reihenfolge. Daten als Text 'YYYY-MM-DD'. */
async function rowsFor(list, ids) {
  if (!ids.length) return [];
  const [rows] = await db.query(
    `SELECT p.id, p.\`${list.fk}\` AS entity_id, p.price_group_id, p.unit, p.amount_cents, p.tax_rate, p.is_public, p.is_from, p.location_id,
            DATE_FORMAT(p.booking_from, '%Y-%m-%d') AS booking_from, DATE_FORMAT(p.booking_until, '%Y-%m-%d') AS booking_until,
            p.booking_until_days,
            DATE_FORMAT(p.date_from, '%Y-%m-%d') AS date_from, DATE_FORMAT(p.date_until, '%Y-%m-%d') AS date_until,
            p.note, p.note_tr, p.sort_order,
            g.label AS group_label, g.slug AS group_slug, g.sort_order AS group_sort, g.is_active AS group_active
       FROM \`${list.table}\` p JOIN price_groups g ON g.id = p.price_group_id
      WHERE p.\`${list.fk}\` IN (?) ORDER BY p.\`${list.fk}\`, p.sort_order`,
    [ids]
  );
  return rows.map((r) => ({ ...r, tax_rate: Number(r.tax_rate), is_public: !!r.is_public, is_from: !!r.is_from, group_active: !!r.group_active }));
}

/**
 * Preisliste eines Eintrags ersetzen. settings: { mode, display }. mode null = keine Angabe bzw.
 * (bei Terminen) keine eigene Liste: dann werden Einstellung und Zeilen entfernt. rows: [{ id, ...ROW_FIELDS }]
 */
async function save(conn, list, entityId, { mode, display = 'all' }, rows) {
  await conn.query(`DELETE FROM \`${list.table}\` WHERE \`${list.fk}\` = ?`, [entityId]);
  if (mode == null) {
    await conn.query(`DELETE FROM \`${list.settings}\` WHERE \`${list.fk}\` = ?`, [entityId]);
    if (!list.keepRowsWithoutMode) return;
  } else {
    await conn.query(
      `INSERT INTO \`${list.settings}\` (\`${list.fk}\`, mode, display) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE mode = VALUES(mode), display = VALUES(display)`,
      [entityId, mode, display]);
  }
  if (!rows.length) return;
  const cols = ['id', list.fk, ...ROW_FIELDS, 'sort_order'];
  await conn.query(
    `INSERT INTO \`${list.table}\` (${cols.map((c) => `\`${c}\``).join(', ')}) VALUES ${rows.map(() => `(${cols.map(() => '?').join(', ')})`).join(', ')}`,
    rows.flatMap((r, i) => [r.id, entityId, ...ROW_FIELDS.map((f) => r[f]), i])
  );
}

/** Preisliste beim Duplizieren mitkopieren (neue Zeilen-IDs) */
async function copy(conn, list, fromId, toId) {
  await conn.query(
    `INSERT INTO \`${list.settings}\` (\`${list.fk}\`, mode, display) SELECT ?, mode, display FROM \`${list.settings}\` WHERE \`${list.fk}\` = ?`,
    [toId, fromId]);
  await conn.query(
    `INSERT INTO \`${list.table}\` (id, \`${list.fk}\`, ${ROW_FIELDS.join(', ')}, sort_order)
     SELECT UUID(), ?, ${ROW_FIELDS.join(', ')}, sort_order FROM \`${list.table}\` WHERE \`${list.fk}\` = ?`,
    [toId, fromId]);
}

module.exports = {
  listGroups, findGroup, groupSlugExists, nextGroupSortOrder, insertGroup, updateGroup, removeGroup, groupUsage,
  ROW_FIELDS, settingsFor, rowsFor, save, copy,
};
