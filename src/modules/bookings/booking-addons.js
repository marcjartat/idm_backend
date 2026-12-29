// Zusätze (orders/addons.js) an Buchungen: Zeiträume, Angebot des Termins und die Funktionen für orders/kinds.js
const db = require('../../db/pool');
const i18n = require('../../lib/i18n');
const time = require('../../lib/time');
const repo = require('./bookings.repository');
const occRepo = require('../events/occurrences.repository');
const occService = require('../events/occurrences.service');

/** Zeiten eines Termins [{ from, to }] in ms. Ohne feste Zeit gilt der ganze Tag, ohne Ende bis Tagesende */
const periodsOf = (o) => o.sessions.map((s) => {
  const at = (date, t) => time.localToUtc(date, t, o.timezone).getTime();
  const next = time.addDays(s.session_date, 1);
  if (s.time_mode !== 'timed') return { from: at(s.session_date, null), to: at(next, null) };
  return { from: at(s.session_date, s.start_time), to: s.end_time ? at(time.sessionEndDate(s), s.end_time) : at(next, null) };
});

/** Kontext für addons.form zu einem Termin (hydriert) */
const contextFor = (o, { quantity = false, external = false, admin = false, lang = i18n.MAIN } = {}) => ({
  levels: [{ column: 'occurrence_id', id: o.id }, { column: 'event_id', id: o.event_id }],
  price: occService.priceContext(o), periods: periodsOf(o), names: !quantity, external, admin, lang,
});

/* ---------- Für orders/kinds.js ---------- */

const holding = { always: ['confirmed', 'received'], until: ['pending'] };

async function periods(ids, range, conn = db) {
  if (!ids.length) return {};
  const [rows] = await conn.query('SELECT id, occurrence_id FROM bookings WHERE id IN (?) AND occurrence_id IS NOT NULL', [ids]);
  const occ = [...new Set(rows.map((r) => r.occurrence_id))];
  if (!occ.length) return {};
  // Zeiten eines Termins ändern sich nicht mit einer Buchung: ohne die Verbindung der Transaktion lesbar
  const [zones] = await conn.query('SELECT id, timezone FROM event_occurrences WHERE id IN (?)', [occ]);
  const [sessions] = await conn.query(
    `SELECT occurrence_id, DATE_FORMAT(session_date, '%Y-%m-%d') AS session_date, time_mode, TIME_FORMAT(start_time, '%H:%i') AS start_time, TIME_FORMAT(end_time, '%H:%i') AS end_time
       FROM event_occurrence_sessions WHERE occurrence_id IN (?)`, [occ]);
  const by = Object.fromEntries(zones.map((z) => [z.id, periodsOf({ timezone: z.timezone, sessions: sessions.filter((s) => s.occurrence_id === z.id) })]));
  return Object.fromEntries(rows.map((r) => [r.id, by[r.occurrence_id] || []]));
}

async function addonContext(id) {
  const b = await repo.findById(id);
  const items = (await repo.itemsFor(id)).filter((it) => it.kind === 'participation');
  const group = (items.find((it) => it.price_group_key) || {}).price_group_key || null;
  const base = { quantity: b.quantity, group, external: b.payment_method === 'external', lang: i18n.pick(b.lang) };
  if (!b.occurrence_id) return { ...base, levels: [{ column: 'event_id', id: b.event_id }], price: null, periods: null };
  const [o] = await occService.hydrate([await occRepo.findById(b.occurrence_id)]);
  return { ...contextFor(o, { external: base.external, lang: base.lang }), ...base };
}

async function personNames(id, conn = db) {
  const [rows] = await conn.query('SELECT id, first_name, last_name FROM booking_participants WHERE booking_id = ?', [id]);
  return Object.fromEntries(rows.map((p) => [p.id, `${p.first_name} ${p.last_name}`]));
}

async function retotal(conn, id, user) {
  await repo.lockBooking(conn, id);
  const b = await repo.findById(id, conn);
  const r = await require('./booking-manage').settle(conn, b, await repo.itemsFor(id, conn), { user, by: 'admin', note: 'Zusätze geändert' });
  return { confirm: r.opened };
}

/** Buchungen zu den Terminen eines Berichts, ohne stornierte und abgelehnte */
async function reportItems(f) {
  const occ = await require('../../lib/reports').occurrences(f);
  if (!occ.length) return [];
  const status = f.status ? [].concat(f.status) : [];
  const [rows] = await db.query(
    `SELECT id, occurrence_id FROM bookings WHERE occurrence_id IN (?) AND status ${status.length ? 'IN (?)' : "NOT IN ('cancelled', 'declined', 'expired')"}`, [occ.map((o) => o.id), ...(status.length ? [status] : [])]);
  const by = new Map(occ.map((o) => [o.id, o]));
  return rows.map((r) => { const o = by.get(r.occurrence_id); return { id: r.id, title: o.title, from: o.first_date, to: o.last_date, place: o.locations || '', place_key: o.id }; });
}

module.exports = { periodsOf, contextFor, kind: { holding, periods, addonContext, personNames, retotal, reportItems, showsLines: true } };
