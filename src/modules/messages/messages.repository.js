const db = require('../../db/pool');

/* ---------- Vorlagen ---------- */

/** { key: geänderte Vorlage } */
async function templates() {
  const [rows] = await db.query(
    `SELECT t.*, u.name AS updated_by_name FROM message_templates t LEFT JOIN users u ON u.id = t.updated_by_user_id`);
  return Object.fromEntries(rows.map((r) => [r.template_key, { ...r, attach_pdf: !!r.attach_pdf, is_active: !!r.is_active }]));
}

async function saveTemplate(key, v, userId) {
  await db.query(
    `INSERT INTO message_templates (template_key, subject, body, attach_pdf, is_active, updated_by_user_id) VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE subject = VALUES(subject), body = VALUES(body), attach_pdf = VALUES(attach_pdf),
       is_active = VALUES(is_active), updated_by_user_id = VALUES(updated_by_user_id)`,
    [key, v.subject, v.body, v.attach_pdf ? 1 : 0, v.is_active ? 1 : 0, userId]);
}

async function deleteTemplate(key) {
  await db.query('DELETE FROM message_templates WHERE template_key = ?', [key]);
}

/** Eigene Übersetzungen der Vorlagen → { <key>: { <lang>: { subject, body, updated_at, updated_by_name } } } */
async function templateTranslations() {
  const [rows] = await db.query(
    `SELECT t.*, u.name AS updated_by_name FROM message_template_translations t LEFT JOIN users u ON u.id = t.updated_by_user_id`);
  const out = {};
  for (const r of rows) (out[r.template_key] ||= {})[r.lang] = r;
  return out;
}

async function saveTemplateTranslation(key, lang, v, userId) {
  await db.query(
    `INSERT INTO message_template_translations (template_key, lang, subject, body, updated_by_user_id) VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE subject = VALUES(subject), body = VALUES(body), updated_by_user_id = VALUES(updated_by_user_id)`,
    [key, lang, v.subject, v.body, userId]);
}

async function deleteTemplateTranslation(key, lang) {
  await db.query('DELETE FROM message_template_translations WHERE template_key = ? AND lang = ?', [key, lang]);
}

/* ---------- Einstellungen ---------- */

async function settings() {
  const [[r]] = await db.query('SELECT * FROM message_settings WHERE id = 1');
  return r || {};
}

const SETTING_FIELDS = ['sender_name', 'reply_to', 'staff_email', 'reminder_days', 'address', 'footer', 'logo_file_id'];

async function saveSettings(v, userId) {
  const keys = SETTING_FIELDS.filter((k) => v[k] !== undefined);
  await db.query(
    `INSERT INTO message_settings (id, ${keys.join(', ')}, updated_by_user_id) VALUES (1, ${keys.map(() => '?').join(', ')}, ?)
     ON DUPLICATE KEY UPDATE ${keys.map((k) => `${k} = VALUES(${k})`).join(', ')}, updated_by_user_id = VALUES(updated_by_user_id)`,
    [...keys.map((k) => v[k]), userId]);
}

/* ---------- Daten für Nachrichten ---------- */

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

module.exports = {
  templates, saveTemplate, deleteTemplate, templateTranslations, saveTemplateTranslation, deleteTemplateTranslation, settings, saveSettings,
  sessionsFor, locationNamesFor, latestBookingId, proofsToRemind, markReminded,
};
