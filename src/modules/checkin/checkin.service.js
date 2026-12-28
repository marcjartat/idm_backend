const config = require('../../config');
const db = require('../../db/pool');
const orders = require('../orders/orders.repository');
const i18n = require('../../lib/i18n');
const time = require('../../lib/time');
const codes = require('../../lib/codes');
const { HttpError, ValidationError } = require('../../lib/errors');
const bookingRepo = require('../bookings/bookings.repository');

// Check-in: Aktion „checkin“ für Tickets (lib/codes). Einmal je Tag vor Ort; ein zweiter Scan am selben Tag wird
// als „schon erfasst“ protokolliert, nicht gesperrt. Anwesenheit = Scans „ok“, die nicht zurückgenommen sind.

const ACTION = 'checkin';

const hhmm = (d, tz) => new Date(d).toLocaleTimeString('de-AT', { timeZone: tz, hour: '2-digit', minute: '2-digit' });

/** Tage eines Termins (YYYY-MM-DD), aus den Tagen bzw. dem Zeitraum */
async function daysOf(occurrenceId, first, last) {
  const [rows] = await db.query(
    "SELECT DISTINCT DATE_FORMAT(session_date, '%Y-%m-%d') AS d FROM event_occurrence_sessions WHERE occurrence_id = ? ORDER BY d", [occurrenceId]);
  if (rows.length) return rows.map((r) => r.d);
  if (!first) return [];
  const out = [];
  for (let d = first; d <= (last || first) && out.length < 366; d = time.addDays(d, 1)) out.push(d);
  return out;
}

/** Ticket-Inhaber: Person oder Platz */
async function holder(code, b) {
  if (code.target_type === 'participant') {
    const [rows] = await db.query('SELECT first_name, last_name, cancelled_at FROM booking_participants WHERE id = ?', [code.target_id]);
    if (rows[0]) return `${rows[0].first_name} ${rows[0].last_name}`.trim();
  }
  return `Platz ${code.seq} von ${b.quantity}`;
}

/** Was beim Scannen zu sehen ist. public: ohne Personendaten, in der Sprache lang */
async function describe(code, { lang = i18n.MAIN, public: isPublic = false } = {}) {
  const b = await bookingRepo.findById(code.ref_id);
  if (!b) return { title: 'Buchung nicht gefunden', lines: [], context: {} };
  let title = b.event_title;
  if (lang !== i18n.MAIN) {
    const ev = (await require('../events/events.service').tr.forLang([b.event_id], lang))[b.event_id];
    if (ev && ev.title) title = ev.title;
  }
  const subtitle = b.occurrence_id ? time.formatDateRange(b.first_date, b.last_date, lang) : '';
  if (isPublic) return { title, subtitle, publicNote: await require('../bookings/booking-tickets').noteText(lang) };
  const tz = b.timezone || config.timezone;
  const name = await holder(code, b);
  const lines = [
    [code.target_type === 'participant' ? 'Person' : 'Ticket', name],
    ['Buchung', `${b.number}${b.company ? ` · ${b.company}` : ''}${code.target_type === 'participant' ? '' : ` · ${b.first_name} ${b.last_name}`}`],
  ];
  if (b.status !== 'confirmed') lines.push(['Status', require('../bookings/bookings.service').STATUSES[b.status] || b.status]);
  if (b.payment_status === 'open') lines.push(['Zahlung', 'offen']);
  const links = [{ href: `/admin/bookings/${b.id}`, label: 'Buchung ansehen' }];
  if (b.occurrence_id) links.push({ href: `/admin/checkin/occurrences/${b.occurrence_id}`, label: 'Anwesenheit des Termins' });
  return { title: name, subtitle: `${title} · ${subtitle}`, lines, links, context: { booking: b, tz, name } };
}

/* ---------- Abschluss ---------- */

const CLOSED_MSG = 'Der Check-in dieses Termins ist abgeschlossen.';

/** Abschluss eines Termins: { closed_at, user_name } oder null */
async function closure(occurrenceId, conn = db) {
  const [rows] = await conn.query(
    'SELECT c.closed_at, u.name AS user_name FROM checkin_closures c LEFT JOIN users u ON u.id = c.closed_by_user_id WHERE c.occurrence_id = ?', [occurrenceId]);
  return rows[0] || null;
}

async function assertOpen(conn, occurrenceId) {
  if (await closure(occurrenceId, conn)) throw new ValidationError({ checkin: CLOSED_MSG });
}

/** Check-in abschließen: danach kein Einchecken und Zurücknehmen mehr (auch nicht per QR-Code) */
async function close(occurrenceId, user) {
  const [[o]] = await db.query('SELECT id FROM event_occurrences WHERE id = ?', [occurrenceId]);
  if (!o) throw new HttpError(404, 'Termin nicht gefunden');
  await db.query('INSERT IGNORE INTO checkin_closures (occurrence_id, closed_by_user_id) VALUES (?, ?)', [occurrenceId, user.id]);
}

/** Abschluss aufheben (nur Admins) */
async function reopen(occurrenceId) {
  await db.query('DELETE FROM checkin_closures WHERE occurrence_id = ?', [occurrenceId]);
}

/** Prüfung vor dem Einchecken: { status, message, day, repeat } */
async function check(code, info, { conn = db } = {}) {
  const b = info.context && info.context.booking;
  if (!b) return { status: 'error', message: 'Zu diesem Code gibt es keine Buchung.' };
  if (b.status !== 'confirmed') return { status: 'error', message: `Die Buchung ist nicht bestätigt (${require('../bookings/bookings.service').STATUSES[b.status] || b.status}).` };
  if (!b.occurrence_id) return { status: 'error', message: 'Die Buchung hat keinen Termin.' };
  if (await closure(b.occurrence_id, conn)) return { status: 'error', message: CLOSED_MSG };
  const tz = info.context.tz;
  const day = time.todayIn(tz);
  const [done] = await conn.query(
    `SELECT s.created_at, u.name FROM access_code_scans s LEFT JOIN users u ON u.id = s.user_id
      WHERE s.code_id = ? AND s.result = 'ok' AND s.day = ? AND s.undone_at IS NULL ORDER BY s.created_at LIMIT 1`, [code.id, day]);
  if (done[0]) {
    return { status: 'warn', repeat: true, day, message: `Heute schon eingecheckt um ${hhmm(done[0].created_at, tz)}${done[0].name ? ` (${done[0].name})` : ''}.` };
  }
  const days = await daysOf(b.occurrence_id, b.first_date, b.last_date);
  if (days.length && !days.includes(day)) {
    const when = time.formatDateRange(b.first_date, b.last_date);
    return { status: 'warn', day, message: day < days[0] ? `Der Termin beginnt erst am ${when}.` : `Heute ist kein Tag dieses Termins (${when}).` };
  }
  return { status: 'ok', day };
}

async function run(conn, code, info, { check: c }) {
  if (c.repeat) return { result: 'repeat', day: c.day, message: c.message };
  return { result: 'ok', day: c.day, message: `${info.context.name} eingecheckt` };
}

const action = {
  key: ACTION, label: 'Check-in', module: 'checkin', targets: ['booking_ticket'], area: 'checkin',
  auto: true, button: 'Einchecken', repeatButton: 'Trotzdem erfassen', okText: 'Eingecheckt',
  describe, check, run,
};

/* ---------- Anwesenheit ---------- */

/** Termine mit Check-in-Tickets (von vor 30 Tagen an), nächste zuerst */
async function occurrences() {
  const [rows] = await db.query(
    `SELECT o.id, DATE_FORMAT(o.first_date, '%Y-%m-%d') AS first_date, DATE_FORMAT(o.last_date, '%Y-%m-%d') AS last_date, e.title,
            COUNT(DISTINCT c.id) AS tickets,
            COUNT(DISTINCT CASE WHEN s.id IS NOT NULL THEN c.id END) AS checked_in
       FROM access_codes c JOIN bookings b ON b.id = c.ref_id AND c.ref_type = 'booking'
       JOIN event_occurrences o ON o.id = b.occurrence_id JOIN events e ON e.id = o.event_id
       LEFT JOIN access_code_scans s ON s.code_id = c.id AND s.result = 'ok' AND s.undone_at IS NULL
      WHERE c.action = ? AND c.revoked_at IS NULL AND COALESCE(o.last_date, o.first_date) >= CURDATE() - INTERVAL 30 DAY
      GROUP BY o.id, o.first_date, o.last_date, e.title ORDER BY o.first_date, e.title`, [ACTION]);
  return rows;
}

/** Anwesenheit eines Termins: { occurrence, days, rows: [{ code, label, booking, byDay: { day: scan } }], counts } */
async function attendance(occurrenceId) {
  const [[o]] = await db.query(
    `SELECT o.id, o.event_id, DATE_FORMAT(o.first_date, '%Y-%m-%d') AS first_date, DATE_FORMAT(o.last_date, '%Y-%m-%d') AS last_date,
            o.timezone, e.title FROM event_occurrences o JOIN events e ON e.id = o.event_id WHERE o.id = ?`, [occurrenceId]);
  if (!o) throw new HttpError(404, 'Termin nicht gefunden');
  const tz = o.timezone || config.timezone;
  const days = await daysOf(o.id, o.first_date, o.last_date);
  const [list] = await db.query(
    `SELECT c.id, c.token, c.target_type, c.target_id, c.seq, b.id AS booking_id, od.number, od.company, od.first_name AS b_first, od.last_name AS b_last,
            b.quantity, p.first_name, p.last_name
       FROM access_codes c JOIN bookings b ON b.id = c.ref_id AND c.ref_type = 'booking' ${orders.join('b')}
       LEFT JOIN booking_participants p ON p.id = c.target_id AND c.target_type = 'participant'
      WHERE c.action = ? AND c.revoked_at IS NULL AND b.occurrence_id = ? AND b.status = 'confirmed'
      ORDER BY COALESCE(p.last_name, od.last_name), COALESCE(p.first_name, od.first_name), od.number, c.seq`, [ACTION, o.id]);
  const scans = await codes.scans(list.map((c) => c.id), { results: ['ok'] });
  const rows = list.map((c) => {
    const byDay = {};
    for (const s of scans) {
      if (s.code_id !== c.id || s.undone_at || !s.day) continue;
      if (!byDay[s.day] || new Date(s.created_at) < new Date(byDay[s.day].created_at)) byDay[s.day] = { ...s, time: hhmm(s.created_at, tz) };
    }
    const label = c.target_type === 'participant' ? `${c.last_name || ''} ${c.first_name || ''}`.trim() : `${c.b_last} ${c.b_first} (Platz ${c.seq} von ${c.quantity})`;
    return { ...c, label, byDay };
  });
  // Tage außerhalb des Termins, an denen trotzdem eingecheckt wurde, mit anzeigen
  const extra = [...new Set(rows.flatMap((r) => Object.keys(r.byDay)))].filter((d) => !days.includes(d));
  const allDays = [...days, ...extra].sort();
  const counts = Object.fromEntries(allDays.map((d) => [d, rows.filter((r) => r.byDay[d]).length]));
  return { occurrence: { ...o, tz }, days: allDays, today: time.todayIn(tz), rows, counts, closed: await closure(o.id) };
}

/** Von Hand einchecken (Verwaltung) */
async function checkInManually(occurrenceId, codeId, day, user) {
  const code = await codes.byId(codeId);
  if (!code || code.action !== ACTION) throw new HttpError(404, 'Ticket nicht gefunden');
  const b = await bookingRepo.findById(code.ref_id);
  if (!b || b.occurrence_id !== occurrenceId) throw new HttpError(404, 'Ticket nicht gefunden');
  if (code.revoked_at || b.status !== 'confirmed') throw new ValidationError({ checkin: 'Dieses Ticket ist nicht gültig.' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day || ''))) throw new ValidationError({ checkin: 'Ungültiger Tag.' });
  await require('../../db/pool').withTransaction(async (conn) => {
    await assertOpen(conn, occurrenceId);
    const [done] = await conn.query("SELECT id FROM access_code_scans WHERE code_id = ? AND result = 'ok' AND day = ? AND undone_at IS NULL", [code.id, day]);
    if (done.length) return;
    await codes.log(conn, code, { result: 'ok', day, manual: true, userId: user.id, note: 'von Hand eingecheckt' });
  });
}

/** Check-in zurücknehmen */
async function undo(scanId, user) {
  const s = await codes.scanById(scanId);
  if (!s || s.action !== ACTION) throw new HttpError(404, 'Eintrag nicht gefunden');
  await require('../../db/pool').withTransaction(async (conn) => {
    const [[b]] = await conn.query("SELECT b.occurrence_id FROM access_codes c JOIN bookings b ON b.id = c.ref_id AND c.ref_type = 'booking' WHERE c.id = ?", [s.code_id]);
    if (b && b.occurrence_id) await assertOpen(conn, b.occurrence_id);
    await codes.undo(conn, s.id, user.id);
  });
}

/** CSV (Semikolon, für Excel) */
function csv(a) {
  const q = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
  const head = ['Name', 'Buchung', 'Firma', ...a.days.map((d) => time.formatDate(d))];
  const lines = a.rows.map((r) => [r.label, r.number, r.company || '', ...a.days.map((d) => (r.byDay[d] ? r.byDay[d].time : ''))]);
  return '﻿' + [head, ...lines].map((l) => l.map(q).join(';')).join('\r\n') + '\r\n';
}

module.exports = { ACTION, action, occurrences, attendance, checkInManually, undo, csv, closure, close, reopen };
