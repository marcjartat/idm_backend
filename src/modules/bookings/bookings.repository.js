const db = require('../../db/pool');
const orders = require('../orders/orders.repository');
const addons = require('../orders/addons');

/* ---------- Buchungsart ---------- */

const SETTING_COLS = 'mode, external_system_id, price_fixed_at, participant_mode, payment_options, approval_required, ticket_action, ticket_mail, salutation_required, company_required, participant_email_required, max_per_booking, '
  + 'manage_edit, manage_cancel, manage_cancel_persons, manage_days';

/** { eventId: Einstellung } */
async function eventSettings(ids) {
  if (!ids.length) return {};
  const [rows] = await db.query(`SELECT event_id AS id, ${SETTING_COLS}, event_requests, event_request_min FROM event_booking WHERE event_id IN (?)`, [ids]);
  return Object.fromEntries(rows.map((r) => [r.id, r]));
}

/** { occurrenceId: eigene Einstellung } */
async function occurrenceSettings(ids) {
  if (!ids.length) return {};
  const [rows] = await db.query(`SELECT occurrence_id AS id, ${SETTING_COLS} FROM event_occurrence_booking WHERE occurrence_id IN (?)`, [ids]);
  return Object.fromEntries(rows.map((r) => [r.id, r]));
}

/** Einstellung speichern; s null = entfernen (Veranstaltung: keine Buchung, Termin: geerbt) */
async function saveSettings(conn, table, fk, id, s) {
  if (!s) {
    await conn.query(`DELETE FROM \`${table}\` WHERE \`${fk}\` = ?`, [id]);
    return;
  }
  await conn.query(
    `INSERT INTO \`${table}\` (\`${fk}\`, mode, external_system_id, price_fixed_at, participant_mode, payment_options, approval_required, ticket_action, ticket_mail,
       salutation_required, company_required, participant_email_required, max_per_booking,
       manage_edit, manage_cancel, manage_cancel_persons, manage_days) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE mode = VALUES(mode), external_system_id = VALUES(external_system_id), price_fixed_at = VALUES(price_fixed_at),
       participant_mode = VALUES(participant_mode), payment_options = VALUES(payment_options), approval_required = VALUES(approval_required),
       ticket_action = VALUES(ticket_action), ticket_mail = VALUES(ticket_mail),
       salutation_required = VALUES(salutation_required), company_required = VALUES(company_required),
       participant_email_required = VALUES(participant_email_required), max_per_booking = VALUES(max_per_booking),
       manage_edit = VALUES(manage_edit), manage_cancel = VALUES(manage_cancel), manage_cancel_persons = VALUES(manage_cancel_persons),
       manage_days = VALUES(manage_days)`,
    [id, s.mode, s.external_system_id || null, s.price_fixed_at, s.participant_mode, s.payment_options || 'invoice', s.approval_required ? 1 : 0,
      s.ticket_action || null, s.ticket_mail ? 1 : 0, s.salutation_required ? 1 : 0, s.company_required ? 1 : 0, s.participant_email_required ? 1 : 0, s.max_per_booking || null,
      s.manage_edit ? 1 : 0, s.manage_cancel ? 1 : 0, s.manage_cancel_persons ? 1 : 0, s.manage_days == null ? null : s.manage_days]);
  // Nur an der Veranstaltung: Anfragen ohne Termin
  if (table === 'event_booking') {
    await conn.query('UPDATE event_booking SET event_requests = ?, event_request_min = ? WHERE event_id = ?',
      [s.event_requests ? 1 : 0, s.event_request_min || null, id]);
  }
}

async function copySettings(conn, table, fk, fromId, toId) {
  const cols = table === 'event_booking' ? `${SETTING_COLS}, event_requests, event_request_min` : SETTING_COLS;
  await conn.query(
    `INSERT INTO \`${table}\` (\`${fk}\`, ${cols}) SELECT ?, ${cols} FROM \`${table}\` WHERE \`${fk}\` = ?`,
    [toId, fromId]);
}

/* ---------- Buchungen ---------- */

// Zählen als belegte Plätze
// Halten Plätze: eingegangen (wartet auf Freigabe), wartet auf Zahlung, bestätigt
const HOLDING = ['received', 'pending', 'confirmed'];

/** Belegte Plätze und offene Anfragen/Warteliste je Termin: { id: { taken, requested, waitlisted } } */
async function seatCounts(occurrenceIds, conn = db) {
  if (!occurrenceIds.length) return {};
  const [rows] = await conn.query(
    `SELECT b.occurrence_id, b.status, SUM(b.quantity) AS n
       FROM bookings b
      WHERE b.occurrence_id IN (?) AND b.status IN ('received', 'pending', 'confirmed', 'requested', 'waitlisted')
        AND NOT (b.status = 'pending' AND b.hold_until IS NOT NULL AND b.hold_until < ?)
      GROUP BY b.occurrence_id, b.status`, [occurrenceIds, new Date()]);
  const out = Object.fromEntries(occurrenceIds.map((id) => [id, { taken: 0, requested: 0, waitlisted: 0 }]));
  for (const r of rows) {
    const c = out[r.occurrence_id];
    if (HOLDING.includes(r.status)) c.taken += Number(r.n);
    else c[r.status] += Number(r.n);
  }
  return out;
}

/** Termin für die Dauer der Transaktion sperren (Platzvergabe nacheinander) */
async function lockOccurrence(conn, id) {
  await conn.query('SELECT id FROM event_occurrences WHERE id = ? FOR UPDATE', [id]);
}

// Was die Buchung selbst weiß. Kunde, Nummer, Link, Gutschein und Zahlung stehen beim Auftrag (Modul orders),
// der Betrag bei seiner Position; beides liefern list, findById und findByToken wie eigene Spalten mit.
const BOOKING_FIELDS = ['occurrence_id', 'event_id', 'kind', 'status', 'quantity', 'price_fixed_at', 'hold_until', 'confirmed_at'];

/** Buchung samt Auftrag und Position anlegen. Position und Buchung haben dieselbe id, der Auftrag hier ebenso; orderId: in diesen Auftrag statt in einen neuen */
async function insert(conn, id, v, orderId = null) {
  const [[ev]] = await conn.query('SELECT title FROM events WHERE id = ?', [v.event_id]);
  if (!orderId) await orders.create(conn, id, v);
  await orders.addItem(conn, { id, order_id: orderId || id, kind: 'booking', label: ev.title, total_cents: v.total_cents, access_token: orderId ? v.access_token : null });
  const cols = ['id', ...BOOKING_FIELDS];
  await conn.query(`INSERT INTO bookings (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
    [id, ...BOOKING_FIELDS.map((f) => (v[f] === undefined ? null : v[f]))]);
}

async function insertParticipants(conn, bookingId, list) {
  if (!list.length) return;
  await conn.query(
    `INSERT INTO booking_participants (id, booking_id, salutation, first_name, last_name, email, is_booker, sort_order) VALUES ?`,
    [list.map((p, i) => [p.id, bookingId, p.salutation || null, p.first_name, p.last_name, p.email, p.is_booker ? 1 : 0, i])]);
}

const ITEM_FIELDS = [
  'participant_id', 'kind', 'label', 'price_option', 'price_group_key', 'price_group_label', 'location_id', 'location_name',
  'unit', 'quantity', 'persons', 'unit_amount_cents', 'total_cents', 'tax_rate',
];

/** Zusätze (kind addon) führt orders/addons.js, sie stehen nicht in booking_items */
async function replaceItems(conn, bookingId, items) {
  items = items.filter((it) => it.kind !== 'addon');
  await conn.query('DELETE FROM booking_items WHERE booking_id = ?', [bookingId]);
  if (!items.length) return;
  await conn.query(
    `INSERT INTO booking_items (id, booking_id, ${ITEM_FIELDS.join(', ')}, sort_order) VALUES ?`,
    [items.map((it, i) => [it.id, bookingId, ...ITEM_FIELDS.map((f) => (it[f] === undefined ? null : it[f])), i])]);
}

const LIST_COLS = `b.*, oi.order_id, oi.total_cents, ${orders.FIELDS.map((f) => `od.${f}`).join(', ')}, ${orders.ITEM_COLS},
  DATE_FORMAT(o.first_date, '%Y-%m-%d') AS first_date, DATE_FORMAT(o.last_date, '%Y-%m-%d') AS last_date,
  o.timezone, o.starts_at, o.capacity, o.status AS occurrence_status, e.title AS event_title, e.slug AS event_slug,
  uu.name AS updated_by_name`;
// Anfragen ohne Termin: occurrence_id leer, die Spalten des Termins sind dann NULL
const LIST_FROM = `FROM bookings b ${orders.join('b')} JOIN events e ON e.id = b.event_id LEFT JOIN event_occurrences o ON o.id = b.occurrence_id
  LEFT JOIN users uu ON uu.id = b.updated_by_user_id`;

/** Buchungen, neueste zuerst. Filter: status, occurrenceId, eventId, withoutOccurrence, q (Nummer, Name, E-Mail, Firma) */
async function list({ status = null, occurrenceId = null, eventId = null, withoutOccurrence = false, q = null, limit = 500 } = {}) {
  const where = [];
  const params = [];
  if (status) { where.push('b.status = ?'); params.push(status); }
  if (occurrenceId) { where.push('b.occurrence_id = ?'); params.push(occurrenceId); }
  if (eventId) { where.push('b.event_id = ?'); params.push(eventId); }
  if (withoutOccurrence) where.push('b.occurrence_id IS NULL');
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    where.push(`(od.number LIKE ? OR od.email LIKE ? OR od.company LIKE ? OR CONCAT(od.first_name, ' ', od.last_name) LIKE ?
      OR b.id IN (SELECT booking_id FROM booking_participants WHERE CONCAT(first_name, ' ', last_name) LIKE ? OR email LIKE ?))`);
    params.push(like, like, like, like, like, like);
  }
  const [rows] = await db.query(
    `SELECT ${LIST_COLS} ${LIST_FROM} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY b.created_at DESC LIMIT ?`,
    [...params, limit]);
  return rows;
}

async function countByStatus() {
  const [rows] = await db.query('SELECT status, COUNT(*) AS n FROM bookings GROUP BY status');
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
}

async function findById(id, conn = db) {
  const [rows] = await conn.query(`SELECT ${LIST_COLS} ${LIST_FROM} WHERE b.id = ?`, [id]);
  return rows[0] || null;
}

async function findByToken(token) {
  const [rows] = await db.query(`SELECT ${LIST_COLS} ${LIST_FROM} WHERE ${orders.TOKEN_WHERE}`, [token, token]);
  return rows[0] || null;
}

/** Teilnehmende einer Buchung; ohne stornierte Personen, außer cancelled: true (nur die stornierten) */
async function participantsFor(bookingId, { cancelled = false, conn = db } = {}) {
  const [rows] = await conn.query(
    `SELECT * FROM booking_participants WHERE booking_id = ? AND cancelled_at IS ${cancelled ? 'NOT ' : ''}NULL ORDER BY sort_order`, [bookingId]);
  return rows.map((p) => ({ ...p, is_booker: !!p.is_booker }));
}

/** Angaben einer Person ändern (Anrede, Name, E-Mail) oder sie stornieren (cancelled_at) */
async function updateParticipant(conn, id, v) {
  const keys = Object.keys(v);
  await conn.query(`UPDATE booking_participants SET ${keys.map((k) => `\`${k}\` = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => v[k]), id]);
}

/** Buchung für die Dauer der Transaktion sperren (Änderungen nacheinander) */
async function lockBooking(conn, id) {
  await conn.query('SELECT id FROM bookings WHERE id = ? FOR UPDATE', [id]);
}

/** Preiszeilen: Teilnahmen, geltende Zusätze (kind addon), Rabatt */
async function itemsFor(bookingId, conn = db) {
  const [rows] = await conn.query('SELECT * FROM booking_items WHERE booking_id = ? ORDER BY sort_order', [bookingId]);
  const items = rows.map((it) => ({ ...it, quantity: Number(it.quantity), tax_rate: it.tax_rate == null ? null : Number(it.tax_rate) }));
  const extra = await addons.active(bookingId, conn);
  if (!extra.length) return items;
  const names = extra.some((r) => r.participant_id) ? await require('./booking-addons').kind.personNames(bookingId, conn) : {};
  const discount = (it) => it.kind === 'discount';
  return [...items.filter((it) => !discount(it)), ...extra.map((r) => addons.line(r, names[r.participant_id])), ...items.filter(discount)];
}

/** Einzelne Angaben ändern (Status, Zahlung, Notiz, Summe); jede landet dort, wo sie hingehört: Buchung, Position oder Auftrag */
async function update(conn, id, v, userId) {
  const now = new Date();
  const own = Object.keys(v).filter((k) => k !== 'total_cents' && !orders.FIELDS.includes(k));
  await conn.query(`UPDATE bookings SET ${own.map((k) => `\`${k}\` = ?, `).join('')}updated_by_user_id = ?${own.includes('updated_at') ? '' : ', updated_at = ?'} WHERE id = ?`,
    [...own.map((k) => v[k]), userId, ...(own.includes('updated_at') ? [] : [now]), id]);
  if ('total_cents' in v) await orders.setItemTotal(conn, id, v.total_cents);
  await orders.update(conn, await orders.orderIdOf(conn, id), Object.fromEntries(Object.entries(v).filter(([k]) => orders.FIELDS.includes(k))), userId);
}

/** Buchungen, deren gehaltene Plätze abgelaufen sind (Status pending) → [id]; was zu einem Warenkorb gehört, verfällt mit seinem Auftrag */
async function expiredHolds(limit = 100) {
  const [rows] = await db.query(
    `SELECT b.id FROM bookings b ${orders.join('b')} WHERE b.status = 'pending' AND b.hold_until < ? AND od.pay_options IS NULL LIMIT ?`, [new Date(), limit]);
  return rows.map((r) => r.id);
}

/** Offene Anfragen ohne Termin, je Veranstaltung → { eventId: n } (ohne eventIds: alle) */
async function openEventRequests(eventIds = null) {
  if (eventIds && !eventIds.length) return {};
  const [rows] = await db.query(
    `SELECT event_id, COUNT(*) AS n FROM bookings WHERE occurrence_id IS NULL AND status IN ('requested', 'waitlisted')
      ${eventIds ? 'AND event_id IN (?)' : ''} GROUP BY event_id`, eventIds ? [eventIds] : []);
  return Object.fromEntries(rows.map((r) => [r.event_id, Number(r.n)]));
}

async function countForOccurrence(occurrenceId) {
  const [[r]] = await db.query('SELECT COUNT(*) AS n FROM bookings WHERE occurrence_id = ?', [occurrenceId]);
  return Number(r.n);
}

module.exports = {
  eventSettings, occurrenceSettings, saveSettings, copySettings,
  seatCounts, lockOccurrence, insert, insertParticipants, replaceItems,
  list, countByStatus, findById, findByToken, participantsFor, updateParticipant, lockBooking, itemsFor, update, countForOccurrence, openEventRequests, expiredHolds,
};
