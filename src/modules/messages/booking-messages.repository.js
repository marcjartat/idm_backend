const db = require('../../db/pool');

/** Tage eines Termins */
async function sessionsFor(occurrenceId) {
  const [rows] = await db.query(
    `SELECT DATE_FORMAT(session_date, '%Y-%m-%d') AS session_date, time_mode,
            TIME_FORMAT(start_time, '%H:%i') AS start_time, TIME_FORMAT(end_time, '%H:%i') AS end_time, note, note_tr
       FROM event_occurrence_sessions WHERE occurrence_id = ? ORDER BY session_date, sort_order, start_time`, [occurrenceId]);
  return rows;
}

/** Namen der Orte eines Termins (Termin und Tage), ohne Doppelte; lang: übersetzte Namen, wo vorhanden */
async function locationNamesFor(occurrenceId, lang = 'de') {
  const [rows] = await db.query(
    `SELECT DISTINCT COALESCE(NULLIF(lt.name, ''), l.name) AS name FROM locations l
       LEFT JOIN location_translations lt ON lt.location_id = l.id AND lt.lang = ?
      WHERE l.id IN (SELECT location_id FROM event_occurrence_locations WHERE occurrence_id = ?)
         OR l.id IN (SELECT sl.location_id FROM event_occurrence_session_locations sl
                       JOIN event_occurrence_sessions s ON s.id = sl.session_id WHERE s.occurrence_id = ?)
      ORDER BY name`, [lang, occurrenceId, occurrenceId]);
  return rows.map((r) => r.name);
}

/** Neueste Buchung (für die Vorschau) */
async function latestBookingId() {
  const [[r]] = await db.query('SELECT id FROM bookings ORDER BY created_at DESC LIMIT 1');
  return r ? r.id : null;
}

/**
 * Offene Nachweise, deren Frist in höchstens `days` Tagen endet und an die noch nicht erinnert wurde,
 * aus laufenden Buchungen künftiger Termine. → [{ booking_id, ids: [...] }]
 */
async function proofsToRemind(days) {
  const [rows] = await db.query(
    `SELECT x.id, x.booking_id FROM booking_participant_requirements x
       JOIN bookings b ON b.id = x.booking_id
       JOIN event_occurrences o ON o.id = b.occurrence_id
      WHERE x.status IN ('open', 'rejected') AND x.due_date IS NOT NULL AND x.reminded_at IS NULL
        AND x.due_date <= CURRENT_DATE() + INTERVAL ? DAY AND x.due_date >= CURRENT_DATE()
        AND b.status IN ('received', 'requested', 'waitlisted', 'pending', 'confirmed')
        AND (o.starts_at IS NULL OR o.starts_at >= UTC_TIMESTAMP())`, [days]);
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.booking_id)) by.set(r.booking_id, []);
    by.get(r.booking_id).push(r.id);
  }
  return [...by.entries()].map(([booking_id, ids]) => ({ booking_id, ids }));
}

async function markReminded(ids) {
  if (ids.length) await db.query('UPDATE booking_participant_requirements SET reminded_at = UTC_TIMESTAMP(3) WHERE id IN (?)', [ids]);
}

module.exports = { sessionsFor, locationNamesFor, latestBookingId, proofsToRemind, markReminded };
