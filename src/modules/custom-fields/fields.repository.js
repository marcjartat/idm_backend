const db = require('../../db/pool');

// target.table und target.fk sind Bezeichner aus dem Code (geprüft in targets.js), keine Eingaben.

const DEF_FIELDS = ['label', 'help_text', 'options', 'is_required', 'is_public', 'child_override', 'is_active', 'sort_order'];

const countSql = (target) =>
  `(SELECT COUNT(*) FROM \`${target.table}\` v WHERE v.field_id = d.id) AS value_count`;

const withCount = (r) => ({ ...r, value_count: Number(r.value_count) });

async function listDefinitions(target, { activeOnly = false } = {}) {
  const [rows] = await db.query(
    `SELECT d.*, ${countSql(target)}
       FROM field_definitions d
      WHERE d.entity_type = ? ${activeOnly ? 'AND d.is_active = 1' : ''}
      ORDER BY d.sort_order, d.label`,
    [target.type]
  );
  return rows.map(withCount);
}

async function findDefinition(target, id) {
  const [rows] = await db.query(
    `SELECT d.*, ${countSql(target)} FROM field_definitions d WHERE d.id = ? AND d.entity_type = ?`,
    [id, target.type]
  );
  return rows[0] ? withCount(rows[0]) : null;
}

async function keyExists(target, key) {
  const [rows] = await db.query('SELECT 1 FROM field_definitions WHERE entity_type = ? AND field_key = ? LIMIT 1', [target.type, key]);
  return rows.length > 0;
}

async function nextSortOrder(target) {
  const [rows] = await db.query('SELECT COALESCE(MAX(sort_order), 0) + 10 AS n FROM field_definitions WHERE entity_type = ?', [target.type]);
  return Number(rows[0].n);
}

const json = (v) => (v == null ? null : JSON.stringify(v));
const defParams = (v) => DEF_FIELDS.map((f) => (f === 'options' ? json(v[f]) : v[f]));

async function insertDefinition(target, id, v, userId) {
  await db.query(
    `INSERT INTO field_definitions (id, entity_type, field_key, type, ${DEF_FIELDS.join(', ')}, created_by_user_id, updated_by_user_id)
     VALUES (?, ?, ?, ?, ${DEF_FIELDS.map(() => '?').join(', ')}, ?, ?)`,
    [id, target.type, v.field_key, v.type, ...defParams(v), userId, userId]
  );
}

async function updateDefinition(target, id, v, userId) {
  await db.query(
    `UPDATE field_definitions SET ${DEF_FIELDS.map((f) => `${f} = ?`).join(', ')}, updated_by_user_id = ?
      WHERE id = ? AND entity_type = ?`,
    [...defParams(v), userId, id, target.type]
  );
}

async function deleteDefinition(target, id) {
  await db.query('DELETE FROM field_definitions WHERE id = ? AND entity_type = ?', [id, target.type]);
}

/** Werte für mehrere Einträge: [{ entity_id, field_id, value }] */
async function valuesFor(target, entityIds) {
  if (!entityIds.length) return [];
  const [rows] = await db.query(
    `SELECT \`${target.fk}\` AS entity_id, field_id, value FROM \`${target.table}\` WHERE \`${target.fk}\` IN (?)`,
    [entityIds]
  );
  return rows;
}

/** value null löscht den Wert. */
async function setValue(conn, target, entityId, fieldId, value) {
  if (value == null) {
    await conn.query(`DELETE FROM \`${target.table}\` WHERE \`${target.fk}\` = ? AND field_id = ?`, [entityId, fieldId]);
  } else {
    await conn.query(
      `INSERT INTO \`${target.table}\` (\`${target.fk}\`, field_id, value) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE value = VALUES(value)`,
      [entityId, fieldId, value]
    );
  }
}

/** Alle Werte eines Eintrags auf einen anderen kopieren (z. B. beim Duplizieren) */
async function copyValues(conn, target, fromId, toId) {
  await conn.query(
    `INSERT INTO \`${target.table}\` (\`${target.fk}\`, field_id, value)
     SELECT ?, field_id, value FROM \`${target.table}\` WHERE \`${target.fk}\` = ?`,
    [toId, fromId]
  );
}

/* ---------- Übersetzte Werte (Text, Text mit Formatierung) ---------- */

/** [{ entity_id, field_id, lang, value }]; lang null = alle Sprachen */
async function translatedValues(type, entityIds, lang = null) {
  if (!entityIds.length) return [];
  const [rows] = await db.query(
    `SELECT entity_id, field_id, lang, value FROM field_value_translations
      WHERE entity_type = ? AND entity_id IN (?) ${lang ? 'AND lang = ?' : ''}`,
    lang ? [type, entityIds, lang] : [type, entityIds]
  );
  return rows;
}

/** value null löscht; lang null löscht alle Sprachen dieses Werts */
async function setTranslatedValue(conn, type, entityId, fieldId, lang, value) {
  if (value == null) {
    await conn.query(
      `DELETE FROM field_value_translations WHERE entity_type = ? AND entity_id = ? AND field_id = ? ${lang ? 'AND lang = ?' : ''}`,
      lang ? [type, entityId, fieldId, lang] : [type, entityId, fieldId]);
    return;
  }
  await conn.query(
    `INSERT INTO field_value_translations (entity_type, entity_id, field_id, lang, value) VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE value = VALUES(value)`,
    [type, entityId, fieldId, lang, value]);
}

async function copyTranslatedValues(conn, type, fromId, toId) {
  await conn.query(
    `INSERT INTO field_value_translations (entity_type, entity_id, field_id, lang, value)
     SELECT entity_type, ?, field_id, lang, value FROM field_value_translations WHERE entity_type = ? AND entity_id = ?`,
    [toId, type, fromId]);
}

module.exports = {
  translatedValues, setTranslatedValue, copyTranslatedValues,
  copyValues,
  listDefinitions, findDefinition, keyExists, nextSortOrder, insertDefinition, updateDefinition, deleteDefinition,
  valuesFor, setValue,
};
