const db = require('../../db/pool');

// Datums- und Zeitspalten kommen als Text ('YYYY-MM-DD', 'HH:MM'), nicht als Date-Objekte:
// Sie sind lokale Werte in der Zeitzone des Termins und dürfen nicht umgerechnet werden.
const OCC_COLS = `o.id, o.event_id, o.status, o.timezone, o.capacity, o.waitlist_enabled,
  o.registration_opens_before_minutes, o.registration_closes_before_minutes, o.note, o.note_tr, o.contact_email, o.contact_phone,
  e.contact_email AS event_contact_email, e.contact_phone AS event_contact_phone,
  DATE_FORMAT(o.first_date, '%Y-%m-%d') AS first_date, DATE_FORMAT(o.last_date, '%Y-%m-%d') AS last_date,
  o.starts_at, o.ends_at, o.created_at, o.updated_at,
  e.title AS event_title, e.slug AS event_slug, e.status AS event_status,
  cu.name AS created_by_name, uu.name AS updated_by_name`;

const BASE = `SELECT ${OCC_COLS}
  FROM event_occurrences o
  JOIN events e ON e.id = o.event_id
  LEFT JOIN users cu ON cu.id = o.created_by_user_id
  LEFT JOIN users uu ON uu.id = o.updated_by_user_id`;

const FIELDS = [
  'status', 'timezone', 'capacity', 'waitlist_enabled',
  'registration_opens_before_minutes', 'registration_closes_before_minutes', 'note', 'note_tr', 'contact_email', 'contact_phone',
  'first_date', 'last_date', 'starts_at', 'ends_at',
];

/**
 * Termine nach Beginn sortiert.
 *   when: 'upcoming' (noch nicht vorbei) | 'past' | null (alle)
 *   from/to: lokale Daten 'YYYY-MM-DD' (Termin überschneidet den Zeitraum)
 *   publicOnly: nur veröffentlichte und abgesagte Termine veröffentlichter Veranstaltungen
 *   ids, eventIds, locationIds (Termin oder einer seiner Tage), status
 */
async function list({ ids = null, when = null, from = null, to = null, status = null, eventIds = null, locationIds = null, publicOnly = false } = {}) {
  const where = [];
  const params = [];
  if (when === 'upcoming') where.push('(o.ends_at IS NULL OR o.ends_at >= UTC_TIMESTAMP())');
  if (when === 'past') where.push('o.ends_at < UTC_TIMESTAMP()');
  if (from) { where.push('o.last_date >= ?'); params.push(from); }
  if (to) { where.push('o.first_date <= ?'); params.push(to); }
  if (status) { where.push('o.status = ?'); params.push(status); }
  if (publicOnly) where.push("o.status IN ('published', 'cancelled') AND e.status = 'published'");
  if (ids) {
    if (!ids.length) return [];
    where.push('o.id IN (?)'); params.push(ids);
  }
  if (eventIds) {
    if (!eventIds.length) return [];
    where.push('o.event_id IN (?)'); params.push(eventIds);
  }
  if (locationIds) {
    if (!locationIds.length) return [];
    where.push(`(o.id IN (SELECT occurrence_id FROM event_occurrence_locations WHERE location_id IN (?))
      OR o.id IN (SELECT s.occurrence_id FROM event_occurrence_sessions s
                  JOIN event_occurrence_session_locations sl ON sl.session_id = s.id WHERE sl.location_id IN (?)))`);
    params.push(locationIds, locationIds);
  }
  const order = when === 'past' ? 'o.starts_at DESC' : 'o.starts_at IS NULL, o.starts_at';
  const [rows] = await db.query(`${BASE} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order}`, params);
  return rows;
}

async function findById(id) {
  const [rows] = await db.query(`${BASE} WHERE o.id = ?`, [id]);
  return rows[0] || null;
}

async function countByEvent(eventIds) {
  if (!eventIds.length) return {};
  const [rows] = await db.query(
    `SELECT event_id, COUNT(*) AS n FROM event_occurrences WHERE event_id IN (?) GROUP BY event_id`, [eventIds]);
  return Object.fromEntries(rows.map((r) => [r.event_id, Number(r.n)]));
}

async function sessionsFor(occurrenceIds) {
  if (!occurrenceIds.length) return [];
  const [rows] = await db.query(
    `SELECT id, occurrence_id, DATE_FORMAT(session_date, '%Y-%m-%d') AS session_date, time_mode,
            TIME_FORMAT(start_time, '%H:%i') AS start_time, TIME_FORMAT(end_time, '%H:%i') AS end_time, note, note_tr, sort_order
       FROM event_occurrence_sessions WHERE occurrence_id IN (?) ORDER BY occurrence_id, sort_order`,
    [occurrenceIds]
  );
  return rows;
}

async function locationIdsFor(occurrenceIds) {
  if (!occurrenceIds.length) return [];
  const [rows] = await db.query(
    'SELECT occurrence_id, location_id FROM event_occurrence_locations WHERE occurrence_id IN (?) ORDER BY sort_order',
    [occurrenceIds]
  );
  return rows;
}

async function sessionLocationIdsFor(sessionIds) {
  if (!sessionIds.length) return [];
  const [rows] = await db.query(
    'SELECT session_id, location_id FROM event_occurrence_session_locations WHERE session_id IN (?) ORDER BY sort_order',
    [sessionIds]
  );
  return rows;
}

async function insert(conn, id, eventId, v, userId) {
  const cols = ['id', 'event_id', ...FIELDS, 'created_by_user_id', 'updated_by_user_id'];
  await conn.query(
    `INSERT INTO event_occurrences (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
    [id, eventId, ...FIELDS.map((f) => v[f]), userId, userId]
  );
}

async function update(conn, id, v, userId) {
  await conn.query(
    `UPDATE event_occurrences SET ${FIELDS.map((f) => `${f} = ?`).join(', ')}, updated_by_user_id = ?,
            updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?`,
    [...FIELDS.map((f) => v[f]), userId, id]
  );
}

async function setStatus(id, status, userId) {
  await db.query('UPDATE event_occurrences SET status = ?, updated_by_user_id = ? WHERE id = ?', [status, userId, id]);
}

async function remove(id) {
  await db.query('DELETE FROM event_occurrences WHERE id = ?', [id]);
}

async function replaceLocations(conn, occurrenceId, locationIds) {
  await conn.query('DELETE FROM event_occurrence_locations WHERE occurrence_id = ?', [occurrenceId]);
  if (!locationIds.length) return;
  await conn.query(
    `INSERT INTO event_occurrence_locations (occurrence_id, location_id, sort_order) VALUES ${locationIds.map(() => '(?, ?, ?)').join(', ')}`,
    locationIds.flatMap((lid, i) => [occurrenceId, lid, i])
  );
}

/**
 * Tage speichern. Vorhandene Tage behalten ihre ID (andere Module, z. B. Referent:innen,
 * hängen daran), neue bekommen eine, entfernte werden gelöscht.
 * sessions: [{ id, session_date, time_mode, start_time, end_time, note, locationIds|null }]
 */
async function saveSessions(conn, occurrenceId, sessions) {
  const [existing] = await conn.query('SELECT id FROM event_occurrence_sessions WHERE occurrence_id = ?', [occurrenceId]);
  const keep = new Set(sessions.map((s) => s.id));
  const gone = existing.map((r) => r.id).filter((id) => !keep.has(id));
  if (gone.length) await conn.query('DELETE FROM event_occurrence_sessions WHERE id IN (?)', [gone]);
  const have = new Set(existing.map((r) => r.id));
  for (const [i, s] of sessions.entries()) {
    const vals = [s.session_date, s.time_mode, s.start_time, s.end_time, s.note, s.note_tr || null, i];
    if (have.has(s.id)) {
      await conn.query(
        `UPDATE event_occurrence_sessions SET session_date = ?, time_mode = ?, start_time = ?, end_time = ?, note = ?, note_tr = ?, sort_order = ?
          WHERE id = ?`, [...vals, s.id]);
    } else {
      await conn.query(
        `INSERT INTO event_occurrence_sessions (session_date, time_mode, start_time, end_time, note, note_tr, sort_order, occurrence_id, id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [...vals, occurrenceId, s.id]);
    }
    await conn.query('DELETE FROM event_occurrence_session_locations WHERE session_id = ?', [s.id]);
    if (s.locationIds && s.locationIds.length) {
      await conn.query(
        `INSERT INTO event_occurrence_session_locations (session_id, location_id, sort_order) VALUES ${s.locationIds.map(() => '(?, ?, ?)').join(', ')}`,
        s.locationIds.flatMap((lid, j) => [s.id, lid, j])
      );
    }
  }
}

/** { occurrenceId: eventId } */
async function eventIdsFor(occurrenceIds) {
  if (!occurrenceIds.length) return {};
  const [rows] = await db.query('SELECT id, event_id FROM event_occurrences WHERE id IN (?)', [occurrenceIds]);
  return Object.fromEntries(rows.map((r) => [r.id, r.event_id]));
}

/** Alle Orts-IDs, die ein Termin verwendet (eigene und die seiner Tage) */
async function usedLocationIds(occurrenceId) {
  const [rows] = await db.query(
    `SELECT location_id FROM event_occurrence_locations WHERE occurrence_id = ?
     UNION SELECT sl.location_id FROM event_occurrence_session_locations sl
       JOIN event_occurrence_sessions s ON s.id = sl.session_id WHERE s.occurrence_id = ?`,
    [occurrenceId, occurrenceId]
  );
  return rows.map((r) => r.location_id);
}

module.exports = {
  list, findById, countByEvent, sessionsFor, locationIdsFor, sessionLocationIdsFor,
  insert, update, setStatus, remove, replaceLocations, saveSessions, usedLocationIds, eventIdsFor,
};
