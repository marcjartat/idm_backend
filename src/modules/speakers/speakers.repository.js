const db = require('../../db/pool');

const FIELDS = ['name', 'title', 'organization', 'bio', 'email', 'phone', 'is_active'];

const usageSql = `(SELECT COUNT(DISTINCT x.occurrence_id) FROM (
    SELECT occurrence_id, speaker_id FROM event_occurrence_speakers
    UNION ALL SELECT s.occurrence_id, ss.speaker_id FROM event_occurrence_session_speakers ss
      JOIN event_occurrence_sessions s ON s.id = ss.session_id) x WHERE x.speaker_id = sp.id) AS usage_count`;

const withUsage = (r) => ({ ...r, usage_count: Number(r.usage_count) });

async function list() {
  const [rows] = await db.query(`SELECT sp.*, ${usageSql} FROM speakers sp ORDER BY sp.name`);
  return rows.map(withUsage);
}

async function find(id) {
  const [rows] = await db.query(
    `SELECT sp.*, ${usageSql}, cu.name AS created_by_name, uu.name AS updated_by_name
       FROM speakers sp LEFT JOIN users cu ON cu.id = sp.created_by_user_id LEFT JOIN users uu ON uu.id = sp.updated_by_user_id
      WHERE sp.id = ?`, [id]);
  return rows[0] ? withUsage(rows[0]) : null;
}

async function insert(id, v, userId) {
  const cols = ['id', ...FIELDS, 'created_by_user_id', 'updated_by_user_id'];
  await db.query(`INSERT INTO speakers (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
    [id, ...FIELDS.map((f) => v[f]), userId, userId]);
}

async function update(id, v, userId) {
  await db.query(`UPDATE speakers SET ${FIELDS.map((f) => `${f} = ?`).join(', ')}, updated_by_user_id = ? WHERE id = ?`,
    [...FIELDS.map((f) => v[f]), userId, id]);
}

async function remove(id) {
  await db.query('DELETE FROM speakers WHERE id = ?', [id]);
}

/* ---------- Zuordnungen ---------- */

async function forOccurrences(occurrenceIds) {
  if (!occurrenceIds.length) return [];
  const [rows] = await db.query(
    'SELECT occurrence_id, speaker_id FROM event_occurrence_speakers WHERE occurrence_id IN (?) ORDER BY sort_order', [occurrenceIds]);
  return rows;
}

/** Abweichungen je Tag: [{ occurrence_id, session_id, speaker_id }] */
async function forSessionsOf(occurrenceIds) {
  if (!occurrenceIds.length) return [];
  const [rows] = await db.query(
    `SELECT s.occurrence_id, ss.session_id, ss.speaker_id FROM event_occurrence_session_speakers ss
       JOIN event_occurrence_sessions s ON s.id = ss.session_id
      WHERE s.occurrence_id IN (?) ORDER BY s.sort_order, ss.sort_order`, [occurrenceIds]);
  return rows;
}

async function byIds(ids) {
  if (!ids.length) return [];
  const [rows] = await db.query('SELECT * FROM speakers WHERE id IN (?)', [ids]);
  return rows;
}

async function insertRows(conn, table, keyCol, key, speakerIds) {
  if (!speakerIds.length) return;
  await conn.query(
    `INSERT INTO ${table} (${keyCol}, speaker_id, sort_order) VALUES ${speakerIds.map(() => '(?, ?, ?)').join(', ')}`,
    speakerIds.flatMap((sid, i) => [key, sid, i]));
}

/** occurrence: [speakerIds]; sessions: { sessionId: [speakerIds] } (nur Tage mit Abweichung) */
async function save(conn, occurrenceId, { occurrence, sessions }) {
  await conn.query('DELETE FROM event_occurrence_speakers WHERE occurrence_id = ?', [occurrenceId]);
  await insertRows(conn, 'event_occurrence_speakers', 'occurrence_id', occurrenceId, occurrence);
  await conn.query(
    `DELETE ss FROM event_occurrence_session_speakers ss JOIN event_occurrence_sessions s ON s.id = ss.session_id
      WHERE s.occurrence_id = ?`, [occurrenceId]);
  // Nur Tage, die es nach dem Speichern des Termins noch gibt
  const [existing] = await conn.query('SELECT id FROM event_occurrence_sessions WHERE occurrence_id = ?', [occurrenceId]);
  const keep = new Set(existing.map((r) => r.id));
  for (const [sessionId, ids] of Object.entries(sessions))
    if (keep.has(sessionId)) await insertRows(conn, 'event_occurrence_session_speakers', 'session_id', sessionId, ids);
}

/** Tage je Termin in Reihenfolge: [{ id, occurrence_id }] */
async function sessionIdsOf(occurrenceIds) {
  if (!occurrenceIds.length) return [];
  const [rows] = await db.query(
    'SELECT id, occurrence_id FROM event_occurrence_sessions WHERE occurrence_id IN (?) ORDER BY sort_order', [occurrenceIds]);
  return rows;
}

/** Beim Duplizieren: Tage werden über ihre Reihenfolge zugeordnet */
async function copy(conn, fromId, toId) {
  await conn.query(
    `INSERT INTO event_occurrence_speakers (occurrence_id, speaker_id, sort_order)
     SELECT ?, speaker_id, sort_order FROM event_occurrence_speakers WHERE occurrence_id = ?`, [toId, fromId]);
  await conn.query(
    `INSERT INTO event_occurrence_session_speakers (session_id, speaker_id, sort_order)
     SELECT t.id, ss.speaker_id, ss.sort_order
       FROM event_occurrence_session_speakers ss
       JOIN event_occurrence_sessions f ON f.id = ss.session_id AND f.occurrence_id = ?
       JOIN event_occurrence_sessions t ON t.occurrence_id = ? AND t.sort_order = f.sort_order`, [fromId, toId]);
}

module.exports = { list, find, insert, update, remove, forOccurrences, forSessionsOf, sessionIdsOf, byIds, save, copy };
