const db = require('../../db/pool');
const orders = require('../orders/orders.repository');

/* ---------- Liste der Voraussetzungen ---------- */

const FIELDS = ['label', 'slug', 'description', 'ask_confirm', 'ask_value', 'value_label', 'ask_file', 'is_active', 'sort_order'];
const bool = (r) => ({ ...r, ask_confirm: !!r.ask_confirm, ask_value: !!r.ask_value, ask_file: !!r.ask_file, is_active: !!r.is_active });

/** Alle Einträge samt Anzahl Veranstaltungen */
async function list() {
  const [rows] = await db.query(
    `SELECT r.*, (SELECT COUNT(*) FROM event_requirements er WHERE er.requirement_id = r.id) AS usage_count
       FROM requirements r ORDER BY r.sort_order, r.label`);
  return rows.map((r) => ({ ...bool(r), usage_count: Number(r.usage_count) }));
}

async function findById(id) {
  const [rows] = await db.query('SELECT * FROM requirements WHERE id = ?', [id]);
  return rows[0] ? bool(rows[0]) : null;
}

async function slugExists(slug, exceptId = null) {
  const [rows] = await db.query('SELECT 1 FROM requirements WHERE slug = ? AND id <> ? LIMIT 1', [slug, exceptId || '']);
  return rows.length > 0;
}

async function nextSortOrder() {
  const [[r]] = await db.query('SELECT COALESCE(MAX(sort_order), 0) + 10 AS n FROM requirements');
  return Number(r.n);
}

async function insert(id, v, userId) {
  const cols = ['id', ...FIELDS, 'created_by_user_id', 'updated_by_user_id'];
  await db.query(`INSERT INTO requirements (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, [id, ...FIELDS.map((f) => v[f]), userId, userId]);
}

async function update(id, v, userId) {
  await db.query(`UPDATE requirements SET ${FIELDS.map((f) => `${f} = ?`).join(', ')}, updated_by_user_id = ? WHERE id = ?`, [...FIELDS.map((f) => v[f]), userId, id]);
}

/** Verwendung in Veranstaltungen und Buchungen */
async function usage(id) {
  const [[a]] = await db.query('SELECT COUNT(*) AS n FROM event_requirements WHERE requirement_id = ?', [id]);
  const [[b]] = await db.query('SELECT COUNT(*) AS n FROM booking_participant_requirements WHERE requirement_id = ?', [id]);
  return { events: Number(a.n), proofs: Number(b.n) };
}

async function remove(id) {
  await db.query('DELETE FROM requirements WHERE id = ?', [id]);
}

/* ---------- Veranstaltungen ---------- */

/** Voraussetzungen je Veranstaltung samt Angaben aus der Liste: { eventId: [...] } */
async function forEvents(eventIds, { activeOnly = false } = {}) {
  if (!eventIds.length) return {};
  const [rows] = await db.query(
    `SELECT er.event_id, er.timing, er.due_days_before, er.sort_order AS event_sort, r.*
       FROM event_requirements er JOIN requirements r ON r.id = er.requirement_id
      WHERE er.event_id IN (?) ${activeOnly ? 'AND r.is_active = 1' : ''}
      ORDER BY er.event_id, er.sort_order, r.sort_order, r.label`, [eventIds]);
  const out = {};
  for (const r of rows) (out[r.event_id] = out[r.event_id] || []).push({ ...bool(r), requirement_id: r.id });
  return out;
}

async function notesFor(eventIds) {
  if (!eventIds.length) return {};
  const [rows] = await db.query('SELECT event_id, note FROM event_requirement_notes WHERE event_id IN (?)', [eventIds]);
  return Object.fromEntries(rows.map((r) => [r.event_id, r.note]));
}

async function saveForEvent(conn, eventId, items, note) {
  await conn.query('DELETE FROM event_requirements WHERE event_id = ?', [eventId]);
  if (items.length) {
    await conn.query('INSERT INTO event_requirements (event_id, requirement_id, timing, due_days_before, sort_order) VALUES ?',
      [items.map((it, i) => [eventId, it.requirement_id, it.timing, it.due_days_before, i])]);
  }
  if (note) await conn.query('INSERT INTO event_requirement_notes (event_id, note) VALUES (?, ?) ON DUPLICATE KEY UPDATE note = VALUES(note)', [eventId, note]);
  else await conn.query('DELETE FROM event_requirement_notes WHERE event_id = ?', [eventId]);
}

async function copyForEvent(conn, fromId, toId) {
  await conn.query(`INSERT INTO event_requirements (event_id, requirement_id, timing, due_days_before, sort_order)
    SELECT ?, requirement_id, timing, due_days_before, sort_order FROM event_requirements WHERE event_id = ?`, [toId, fromId]);
  await conn.query('INSERT INTO event_requirement_notes (event_id, note) SELECT ?, note FROM event_requirement_notes WHERE event_id = ?', [toId, fromId]);
}

/* ---------- Nachweise ---------- */

const PROOF_COLS = `x.id, x.booking_id, x.participant_id, x.requirement_id, x.label, x.timing,
  DATE_FORMAT(x.due_date, '%Y-%m-%d') AS due_date, x.confirmed, x.value, x.file_id, x.status, x.review_note,
  x.submitted_at, x.reviewed_at, x.updated_at, r.ask_confirm, r.ask_value, r.value_label, r.ask_file, r.description,
  f.original_name AS file_name, f.size_bytes AS file_size, ru.name AS reviewed_by_name, x.entered_by_user_id, eu.name AS entered_by_name`;
const PROOF_FROM = `FROM booking_participant_requirements x
  JOIN requirements r ON r.id = x.requirement_id
  LEFT JOIN files f ON f.id = x.file_id
  LEFT JOIN users ru ON ru.id = x.reviewed_by_user_id
  LEFT JOIN users eu ON eu.id = x.entered_by_user_id`;
const proofOut = (r) => ({ ...r, confirmed: !!r.confirmed, ask_confirm: !!r.ask_confirm, ask_value: !!r.ask_value, ask_file: !!r.ask_file });

async function insertProofs(conn, rows) {
  if (!rows.length) return;
  const cols = ['id', 'booking_id', 'participant_id', 'requirement_id', 'label', 'timing', 'due_date', 'confirmed', 'value', 'file_id', 'status', 'submitted_at'];
  await conn.query(`INSERT INTO booking_participant_requirements (${cols.join(', ')}) VALUES ?`, [rows.map((r) => cols.map((c) => r[c]))]);
}

async function proofsForBooking(bookingId) {
  const [rows] = await db.query(`SELECT ${PROOF_COLS} ${PROOF_FROM} WHERE x.booking_id = ? ORDER BY x.participant_id, r.sort_order`, [bookingId]);
  return rows.map(proofOut);
}

async function findProof(id) {
  const [rows] = await db.query(`SELECT ${PROOF_COLS} ${PROOF_FROM} WHERE x.id = ?`, [id]);
  return rows[0] ? proofOut(rows[0]) : null;
}

async function updateProof(conn, id, v) {
  const keys = Object.keys(v);
  await conn.query(`UPDATE booking_participant_requirements SET ${keys.map((k) => `\`${k}\` = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => v[k]), id]);
}

/**
 * Nachweise, die noch zu tun sind (offen, eingereicht, abgelehnt), nur aus laufenden Buchungen.
 * status: einschränken; nach Frist sortiert.
 */
async function openProofs({ status = null } = {}) {
  const st = status ? [status] : ['open', 'submitted', 'rejected'];
  const [rows] = await db.query(
    `SELECT ${PROOF_COLS}, p.first_name, p.last_name, od.number, b.status AS booking_status, od.email AS booker_email,
            e.title AS event_title, DATE_FORMAT(o.first_date, '%Y-%m-%d') AS first_date, DATE_FORMAT(o.last_date, '%Y-%m-%d') AS last_date
       ${PROOF_FROM}
       JOIN booking_participants p ON p.id = x.participant_id
       JOIN bookings b ON b.id = x.booking_id ${orders.join('b')}
       JOIN event_occurrences o ON o.id = b.occurrence_id
       JOIN events e ON e.id = o.event_id
      WHERE x.status IN (?) AND b.status IN ('received', 'requested', 'waitlisted', 'pending', 'confirmed') AND p.cancelled_at IS NULL
        AND (o.ends_at IS NULL OR o.ends_at >= UTC_TIMESTAMP())
      ORDER BY x.due_date IS NULL, x.due_date, o.starts_at, od.number`, [st]);
  return rows.map(proofOut);
}

async function countOpen() {
  const [rows] = await db.query(
    `SELECT x.status, COUNT(*) AS n FROM booking_participant_requirements x JOIN bookings b ON b.id = x.booking_id
       JOIN booking_participants p ON p.id = x.participant_id
       JOIN event_occurrences o ON o.id = b.occurrence_id
      WHERE b.status IN ('received', 'requested', 'waitlisted', 'pending', 'confirmed') AND p.cancelled_at IS NULL AND (o.ends_at IS NULL OR o.ends_at >= UTC_TIMESTAMP())
      GROUP BY x.status`);
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
}

/** Andere Person (Austausch): Nachweise der Person wieder offen, Eingereichtes verworfen → Anzahl */
async function resetProofs(conn, participantId) {
  const [r] = await conn.query(
    `UPDATE booking_participant_requirements SET status = 'open', confirmed = 0, value = NULL, file_id = NULL, submitted_at = NULL,
       review_note = NULL, reviewed_at = NULL, reviewed_by_user_id = NULL, entered_by_user_id = NULL, reminded_at = NULL
      WHERE participant_id = ? AND (status <> 'open' OR confirmed = 1 OR value IS NOT NULL OR file_id IS NOT NULL)`, [participantId]);
  return r.affectedRows;
}

module.exports = {
  resetProofs,
  list, findById, slugExists, nextSortOrder, insert, update, usage, remove,
  forEvents, notesFor, saveForEvent, copyForEvent,
  insertProofs, proofsForBooking, findProof, updateProof, openProofs, countOpen,
};
