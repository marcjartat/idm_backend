const db = require('../../db/pool');

const DEF_FIELDS = ['label', 'help_text', 'options', 'is_required', 'is_public', 'occurrence_override', 'is_active', 'sort_order'];

async function listDefinitions({ activeOnly = false } = {}) {
  const [rows] = await db.query(
    `SELECT d.*, (SELECT COUNT(*) FROM event_field_values v WHERE v.field_id = d.id) AS value_count
       FROM event_field_definitions d
      ${activeOnly ? 'WHERE d.is_active = 1' : ''}
      ORDER BY d.sort_order, d.label`
  );
  return rows.map((r) => ({ ...r, value_count: Number(r.value_count) }));
}

async function findDefinition(id) {
  const [rows] = await db.query(
    `SELECT d.*, (SELECT COUNT(*) FROM event_field_values v WHERE v.field_id = d.id) AS value_count
       FROM event_field_definitions d WHERE d.id = ?`, [id]);
  return rows[0] ? { ...rows[0], value_count: Number(rows[0].value_count) } : null;
}

async function keyExists(key, exceptId = null) {
  const [rows] = await db.query('SELECT 1 FROM event_field_definitions WHERE field_key = ? AND id <> ? LIMIT 1', [key, exceptId || '']);
  return rows.length > 0;
}

async function nextSortOrder() {
  const [rows] = await db.query('SELECT COALESCE(MAX(sort_order), 0) + 10 AS n FROM event_field_definitions');
  return Number(rows[0].n);
}

const json = (v) => (v == null ? null : JSON.stringify(v));

async function insertDefinition(id, v, userId) {
  await db.query(
    `INSERT INTO event_field_definitions (id, field_key, type, ${DEF_FIELDS.join(', ')}, created_by_user_id, updated_by_user_id)
     VALUES (?, ?, ?, ${DEF_FIELDS.map(() => '?').join(', ')}, ?, ?)`,
    [id, v.field_key, v.type, ...DEF_FIELDS.map((f) => (f === 'options' ? json(v[f]) : v[f])), userId, userId]
  );
}

async function updateDefinition(id, v, userId) {
  await db.query(
    `UPDATE event_field_definitions SET ${DEF_FIELDS.map((f) => `${f} = ?`).join(', ')}, updated_by_user_id = ? WHERE id = ?`,
    [...DEF_FIELDS.map((f) => (f === 'options' ? json(v[f]) : v[f])), userId, id]
  );
}

async function deleteDefinition(id) {
  await db.query('DELETE FROM event_field_definitions WHERE id = ?', [id]);
}

/** Werte für mehrere Veranstaltungen: [{ event_id, field_id, value }] */
async function valuesFor(eventIds) {
  if (!eventIds.length) return [];
  const [rows] = await db.query('SELECT event_id, field_id, value FROM event_field_values WHERE event_id IN (?)', [eventIds]);
  return rows;
}

/** value null löscht den Wert. */
async function setValue(conn, eventId, fieldId, value) {
  if (value == null) {
    await conn.query('DELETE FROM event_field_values WHERE event_id = ? AND field_id = ?', [eventId, fieldId]);
  } else {
    await conn.query(
      'INSERT INTO event_field_values (event_id, field_id, value) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)',
      [eventId, fieldId, value]
    );
  }
}

module.exports = {
  listDefinitions, findDefinition, keyExists, nextSortOrder, insertDefinition, updateDefinition, deleteDefinition,
  valuesFor, setValue,
};
