// Berichte der Buchungen (lib/reports): Auslastung je Termin und Teilnehmende je Person.
const db = require('../../db/pool');
const orders = require('../orders/orders.repository');
const reports = require('../../lib/reports');

const MODULE = 'bookings';

/* ---------- Auslastung ---------- */

const occupancy = {
  key: 'occupancy',
  label: 'Auslastung',
  description: 'Je Termin: Plätze, bestätigt, offen, Warteliste, frei, Auslastung und Umsatz der bestätigten Buchungen.',
  module: MODULE,
  order: 10,
  filters: ['period', 'day', 'event', 'occurrence', 'location', 'category'],
  async run(f, ctx) {
    const occs = await reports.occurrences(f);
    const stats = {};
    if (occs.length) {
      const [rows] = await db.query(
        `SELECT occurrence_id, status, SUM(quantity) AS seats, COUNT(*) AS n, SUM(COALESCE(oi.total_cents, 0)) AS total
           FROM bookings b JOIN order_items oi ON oi.id = b.id WHERE occurrence_id IN (?) GROUP BY occurrence_id, status`, [occs.map((o) => o.id)]);
      for (const r of rows) (stats[r.occurrence_id] ||= {})[r.status] = { seats: Number(r.seats), n: Number(r.n), total: Number(r.total) };
    }
    const rows = occs.map((o) => {
      const s = stats[o.id] || {};
      const seats = (k) => (s[k] ? s[k].seats : 0);
      const open = seats('received') + seats('requested') + seats('pending');
      // eingegangene und auf Zahlung wartende Buchungen halten ihre Plätze (wie beim Buchen)
      const taken = seats('confirmed') + seats('received') + seats('pending');
      return {
        id: o.id, event_id: o.event_id, _href: `/admin/occurrences/${o.id}`,
        title: o.title, first_date: o.first_date, last_date: o.last_date, locations: o.locations || '',
        status: { draft: 'Entwurf', published: 'veröffentlicht', cancelled: 'abgesagt' }[o.status] || o.status,
        capacity: o.capacity, confirmed: seats('confirmed'), open, waitlisted: seats('waitlisted'),
        free: o.capacity == null ? null : Math.max(o.capacity - taken, 0),
        load: o.capacity ? taken / o.capacity : null,
        bookings: Object.entries(s).filter(([k]) => ['confirmed', 'received', 'requested', 'pending'].includes(k)).reduce((n, [, v]) => n + v.n, 0),
        revenue: s.confirmed ? s.confirmed.total : 0,
      };
    });
    const columns = [
      { key: 'title', label: 'Veranstaltung' }, { key: 'first_date', label: 'Beginn', type: 'date' }, { key: 'last_date', label: 'Ende', type: 'date' },
      { key: 'locations', label: 'Ort' }, { key: 'status', label: 'Termin' }, { key: 'capacity', label: 'Plätze', type: 'int' },
      { key: 'confirmed', label: 'Bestätigt', type: 'int' }, { key: 'open', label: 'Offen', type: 'int' }, { key: 'waitlisted', label: 'Warteliste', type: 'int' },
      { key: 'free', label: 'Frei', type: 'int' }, { key: 'load', label: 'Auslastung', type: 'percent' }, { key: 'bookings', label: 'Buchungen', type: 'int' },
      { key: 'revenue', label: 'Umsatz bestätigt', type: 'money' },
    ];
    columns.push(...await ctx.extendRows('occurrence', rows, ctx));
    const totals = reports.sum(rows, columns, ['capacity', 'confirmed', 'open', 'waitlisted', 'free', 'bookings', 'revenue'], `Summe (${rows.length} Termine)`);
    const cap = rows.filter((r) => r.capacity).reduce((n, r) => n + r.capacity, 0);
    totals.load = cap ? rows.filter((r) => r.capacity).reduce((n, r) => n + r.load * r.capacity, 0) / cap : null;
    return {
      tables: [{ name: 'Auslastung', columns, rows, totals: rows.length ? totals : null }],
      notes: rows.some((r) => r.capacity == null) ? ['Termine ohne Platzangabe: ohne „Frei“ und „Auslastung“.'] : [],
    };
  },
};

/* ---------- Teilnehmende ---------- */

/** Zeilen je Person (bei Buchungen nach Anzahl je Buchung) für die gewählten Termine und Status */
async function participantRows(occs, f) {
  if (!occs.length) return [];
  const byId = new Map(occs.map((o) => [o.id, o]));
  const [rows] = await db.query(
    `SELECT b.id AS booking_id, od.number, b.status, b.quantity, b.occurrence_id, od.company, od.email AS b_email, od.phone AS b_phone,
            od.first_name AS b_first, od.last_name AS b_last, od.message, b.created_at,
            p.id AS participant_id, p.first_name, p.last_name, p.email, p.is_booker
       FROM bookings b ${orders.join('b')} LEFT JOIN booking_participants p ON p.booking_id = b.id AND p.cancelled_at IS NULL
      WHERE b.occurrence_id IN (?) AND b.status IN (?)
      ORDER BY b.occurrence_id, COALESCE(p.last_name, od.last_name), COALESCE(p.first_name, od.first_name), od.number`,
    [occs.map((o) => o.id), f.statusList]);
  const STATUS = require('./bookings.service').STATUSES;
  return rows.map((r) => {
    const o = byId.get(r.occurrence_id);
    const person = !!r.participant_id;
    return {
      id: r.participant_id || r.booking_id, booking_id: r.booking_id, participant_id: r.participant_id, occurrence_id: r.occurrence_id,
      _href: `/admin/bookings/${r.booking_id}`,
      last_name: person ? r.last_name : r.b_last, first_name: person ? r.first_name : r.b_first,
      email: person ? r.email || '' : r.b_email, persons: person ? 1 : r.quantity,
      title: o.title, first_date: o.first_date, number: r.number, status: STATUS[r.status] || r.status, company: r.company || '',
      booker: person && r.is_booker ? '' : `${r.b_first} ${r.b_last}`, booker_email: r.b_email, phone: r.b_phone || '',
      message: r.message || '', booked_at: r.created_at,
    };
  });
}

// Grundspalten je Person (auch für Listenvorlagen und die Teilnehmerseite)
const BASE_COLUMNS = [
  { key: 'last_name', label: 'Nachname' }, { key: 'first_name', label: 'Vorname' }, { key: 'email', label: 'E-Mail' },
  { key: 'company', label: 'Firma' }, { key: 'persons', label: 'Personen', type: 'int' },
  { key: 'title', label: 'Veranstaltung' }, { key: 'first_date', label: 'Beginn', type: 'date' },
  { key: 'number', label: 'Buchung' }, { key: 'status', label: 'Status' },
  { key: 'booker', label: 'Gebucht von' }, { key: 'booker_email', label: 'E-Mail Buchende' }, { key: 'phone', label: 'Telefon' },
  { key: 'booked_at', label: 'Gebucht am', type: 'datetime' }, { key: 'message', label: 'Nachricht', type: 'wrap' },
];

const participants = {
  key: 'participants',
  label: 'Teilnehmende',
  description: 'Je Person: Termin, Buchung, Kontakt, Firma, Antworten auf Buchungsfragen. Bei Buchungen nach Anzahl eine Zeile je Buchung. Mit „Liste“ nur Spalten und Zeilen einer Listenvorlage.',
  module: MODULE,
  order: 20,
  filters: ['period', 'day', 'event', 'occurrence', 'location', 'category', 'status'],
  extra: [{
    key: 'list', label: 'Liste',
    options: async () => (await require('./participant-lists').all()).map((l) => ({ value: l.id, label: l.name })),
  }],
  async run(f, ctx) {
    const occs = await reports.occurrences(f);
    let rows = await participantRows(occs, f);
    let columns = BASE_COLUMNS.filter((c) => c.key !== 'message');
    columns.push(...await ctx.extendRows('participant', rows, ctx));
    columns.push(BASE_COLUMNS.find((c) => c.key === 'message'));
    const list = f.extra.list ? await require('./participant-lists').find(f.extra.list) : null;
    if (list) {
      // Veranstaltung und Beginn bleiben vorne, damit mehrere Termine unterscheidbar sind
      const r = require('./participant-lists').apply(list, columns, rows);
      rows = r.rows;
      columns = [...columns.filter((c) => ['title', 'first_date'].includes(c.key)), ...r.columns.filter((c) => !['title', 'first_date'].includes(c.key))];
    }
    const persons = rows.reduce((n, r) => n + r.persons, 0);
    const first = columns[0].key;
    return {
      tables: [{ name: list ? list.name.slice(0, 31) : 'Teilnehmende', columns, rows, totals: rows.length ? { [first]: `${persons} Person(en)`, ...(columns.some((c) => c.key === 'persons') ? { persons } : {}) } : null }],
    };
  },
};

function register() {
  reports.registerReport(occupancy);
  reports.registerReport(participants);
}

module.exports = { register, participantRows, BASE_COLUMNS };
