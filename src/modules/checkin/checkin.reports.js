// Berichte des Check-ins (lib/reports): Anwesenheit je Termin und Tag; Spalte „Eingecheckt“ im Bericht Teilnehmende.
const db = require('../../db/pool');
const reports = require('../../lib/reports');
const time = require('../../lib/time');
const codes = require('../../lib/codes');
const service = require('./checkin.service');

const MODULE = 'checkin';

/** Termine (aus der Liste) mit Check-in-Tickets */
async function withTickets(occIds) {
  if (!occIds.length) return new Set();
  const [rows] = await db.query(
    `SELECT DISTINCT b.occurrence_id FROM access_codes c JOIN bookings b ON b.id = c.ref_id AND c.ref_type = 'booking'
      WHERE c.action = ? AND b.occurrence_id IN (?)`, [service.ACTION, occIds]);
  return new Set(rows.map((r) => r.occurrence_id));
}

const attendance = {
  key: 'attendance',
  label: 'Anwesenheit',
  description: 'Check-in per QR-Code: je Termin und Tag erwartet, anwesend, nicht erschienen und Quote; dazu die Liste je Person und Tag.',
  module: MODULE,
  order: 50,
  filters: ['period', 'day', 'event', 'occurrence', 'location', 'category'],
  async run(f) {
    const occs = await reports.occurrences(f);
    const has = await withTickets(occs.map((o) => o.id));
    const overview = [];
    const persons = [];
    for (const o of occs.filter((x) => has.has(x.id))) {
      const a = await service.attendance(o.id);
      for (const d of a.days) {
        if (f.day && d !== f.day) continue;
        const present = a.counts[d] || 0;
        const past = d <= a.today;
        overview.push({
          id: `${o.id}-${d}`, _href: `/admin/checkin/occurrences/${o.id}`, title: o.title, date: d, day: time.formatDate(d, { weekday: true }),
          expected: a.rows.length, present, absent: past ? a.rows.length - present : null, rate: past && a.rows.length ? present / a.rows.length : null,
        });
        for (const r of a.rows) {
          const s = r.byDay[d];
          persons.push({
            id: `${r.id}-${d}`, _href: `/admin/bookings/${r.booking_id}`, title: o.title, date: d, name: r.label, company: r.company || '', number: r.number,
            present: s ? 'ja' : past ? 'nein' : '', time: s ? s.time : '', manual: s && s.manual ? 'von Hand' : '',
          });
        }
      }
    }
    const ovCols = [
      { key: 'title', label: 'Veranstaltung' }, { key: 'date', label: 'Datum', type: 'date' }, { key: 'day', label: 'Tag' },
      { key: 'expected', label: 'Tickets', type: 'int' }, { key: 'present', label: 'Anwesend', type: 'int' },
      { key: 'absent', label: 'Nicht erschienen', type: 'int' }, { key: 'rate', label: 'Quote', type: 'percent' },
    ];
    return {
      tables: [
        { name: 'Übersicht', title: 'Je Termin und Tag', columns: ovCols, rows: overview, totals: overview.length ? reports.sum(overview, ovCols, ['expected', 'present', 'absent'], 'Summe') : null },
        {
          name: 'Personen', title: 'Je Person und Tag',
          columns: [{ key: 'title', label: 'Veranstaltung' }, { key: 'date', label: 'Datum', type: 'date' }, { key: 'name', label: 'Name' }, { key: 'company', label: 'Firma' },
            { key: 'number', label: 'Buchung' }, { key: 'present', label: 'Anwesend' }, { key: 'time', label: 'Uhrzeit' }, { key: 'manual', label: 'Erfasst' }],
          rows: persons,
        },
      ],
      notes: [
        ...(occs.length && !overview.length ? ['Keine Termine mit Check-in-Tickets in dieser Auswahl.'] : []),
        'Nicht erschienen und Quote erst ab dem jeweiligen Tag.',
      ],
    };
  },
};

/** Spalte „Eingecheckt“ (Tage) im Bericht Teilnehmende */
const columns = {
  key: 'checkin', target: 'participant', module: MODULE,
  async columns(ctx, rows) {
    const bookingIds = [...new Set(rows.map((r) => r.booking_id))];
    if (!bookingIds.length) return [];
    const [list] = await db.query("SELECT id, ref_id, target_type, target_id FROM access_codes WHERE action = ? AND ref_type = 'booking' AND ref_id IN (?) AND revoked_at IS NULL", [service.ACTION, bookingIds]);
    if (!list.length) return [];
    ctx.ciCodes = list;
    ctx.ciScans = await codes.scans(list.map((c) => c.id), { results: ['ok'] });
    return [{ key: 'checked_in', label: 'Eingecheckt' }];
  },
  async values(rows, ctx) {
    const out = {};
    for (const r of rows) {
      const mine = ctx.ciCodes.filter((c) => c.ref_id === r.booking_id && (r.participant_id ? c.target_id === r.participant_id : true));
      const days = [...new Set(ctx.ciScans.filter((s) => mine.some((c) => c.id === s.code_id) && !s.undone_at && s.day).map((s) => s.day))].sort();
      out[r.id] = { checked_in: days.map((d) => time.formatDate(d).slice(0, 6)).join(', ') };
    }
    return out;
  },
};

function register() {
  reports.registerReport(attendance);
  reports.registerColumns(columns);
}

module.exports = { register };
