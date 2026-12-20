// Berichte der Buchungsfragen (lib/reports): Tagesliste (z. B. Essen, Übernachtung), Auszählung der Antworten,
// Antworten als Spalten im Bericht „Teilnehmende“.
const db = require('../../db/pool');
const reports = require('../../lib/reports');
const time = require('../../lib/time');
const service = require('./questions.service');

const MODULE = 'booking-questions';
const { DAY_TYPES, MULTI, parseJson, dayLabel } = service;

/** Fragen des Katalogs (auch deaktivierte, sie können Antworten haben) */
async function catalog(types = null) {
  const [rows] = await db.query(`SELECT id, question_key, label, field_type, scope, options, is_active FROM booking_questions
    ${types ? 'WHERE field_type IN (?)' : ''} ORDER BY sort_order, label`, types ? [types] : []);
  return rows.map((q) => ({ ...q, options: parseJson(q.options, []) }));
}
const qLabel = (q) => q.label + (q.is_active ? '' : ' (deaktiviert)');

/** Kurzform eines Tags für Tabellen: 09.03. bzw. Nacht 09.03.→10.03. */
const short = (type, key) => {
  const d = (k) => time.formatDate(k).slice(0, 6);
  return type === 'nights' ? `${d(key)}→${d(time.addDays(key, 1))}` : d(key);
};

/** Antwort als kurzer Text für Spalten */
function cellText(a) {
  const v = parseJson(a.value, null);
  if (DAY_TYPES.includes(a.field_type) && Array.isArray(v)) return v.map((k) => short(a.field_type, k)).join(', ');
  return a.display;
}

/** Antworten zu Buchungen: [{ booking_id, participant_id, question_id, question_key, label, field_type, value, display }] */
async function answersOf(bookingIds, questionIds = null) {
  if (!bookingIds.length) return [];
  const [rows] = await db.query(
    `SELECT booking_id, participant_id, question_id, question_key, label, field_type, value, display FROM booking_answers
      WHERE booking_id IN (?)${questionIds ? ' AND question_id IN (?)' : ''} ORDER BY sort_order`, questionIds ? [bookingIds, questionIds] : [bookingIds]);
  return rows;
}

/* ---------- Spalten im Bericht „Teilnehmende“ ---------- */

const columns = {
  key: 'booking-questions', target: 'participant', module: MODULE,
  async columns(ctx, rows) {
    const all = await answersOf([...new Set(rows.map((r) => r.booking_id))]);
    ctx.bqAnswers = all;
    // Fragen in der Reihenfolge des Katalogs; gelöschte Fragen hinten
    const order = (await catalog()).map((q) => q.question_key);
    const keys = [...new Set(all.map((a) => a.question_key))].sort((a, b) => (order.indexOf(a) + 1 || 1e6) - (order.indexOf(b) + 1 || 1e6));
    return keys.map((k) => ({ key: `bq_${k}`, label: all.find((a) => a.question_key === k).label, type: 'wrap' }));
  },
  async values(rows, ctx) {
    const out = {};
    for (const r of rows) {
      const mine = ctx.bqAnswers.filter((a) => a.booking_id === r.booking_id && (!a.participant_id || a.participant_id === r.participant_id));
      out[r.id] = Object.fromEntries(mine.map((a) => [`bq_${a.question_key}`, cellText(a)]));
    }
    return out;
  },
};

/* ---------- Tagesliste ---------- */

const dayList = {
  key: 'day-list',
  label: 'Tagesliste (Essen, Übernachtung …)',
  description: 'Je Tag bzw. Nacht: wie viele Personen eine Frage der Art „Tage“ oder „Nächte“ angehakt haben, z. B. Mittagessen oder Übernachtung, optional aufgeteilt nach einer Auswahl (z. B. vegetarisch). Mit Namensliste.',
  module: MODULE,
  order: 30,
  filters: ['period', 'day', 'event', 'occurrence', 'location', 'category', 'status'],
  extra: [
    { key: 'question', label: 'Frage', required: true, options: async () => (await catalog(DAY_TYPES)).map((q) => ({ value: q.id, label: `${qLabel(q)} (${q.field_type === 'nights' ? 'Nächte' : 'Tage'})` })) },
    { key: 'split', label: 'Aufteilen nach', options: async () => (await catalog(['select', 'boolean'])).map((q) => ({ value: q.id, label: qLabel(q) })) },
  ],
  async run(f) {
    const [q] = (await catalog(DAY_TYPES)).filter((x) => x.id === f.extra.question);
    if (!q) return { tables: [], notes: ['Bitte eine Frage der Art „Tage“ oder „Nächte“ wählen.'] };
    const split = f.extra.split ? (await catalog(['select', 'boolean'])).find((x) => x.id === f.extra.split) : null;
    const occs = await reports.occurrences(f);
    const people = await require('../bookings/booking-reports').participantRows(occs, f);
    const answers = await answersOf([...new Set(people.map((p) => p.booking_id))], [q.id, ...(split ? [split.id] : [])]);
    // Wahl der Aufteilung je Person (Antwort der Person, sonst der Buchung)
    const splitOpts = split ? (split.field_type === 'boolean' ? [{ key: 'true', label: 'Ja' }, { key: 'false', label: 'Nein' }] : split.options) : [];
    const splitOf = (p) => {
      if (!split) return null;
      const a = answers.find((x) => x.question_id === split.id && x.booking_id === p.booking_id && x.participant_id === p.participant_id)
        || answers.find((x) => x.question_id === split.id && x.booking_id === p.booking_id && !x.participant_id);
      if (!a) return null;
      const v = parseJson(a.value, null);
      return v == null ? null : String(v);
    };
    // Tage je Person: eigene Antwort, sonst die der Buchung (gilt für alle Personen der Buchung)
    const names = [];
    for (const p of people) {
      const a = answers.find((x) => x.question_id === q.id && x.booking_id === p.booking_id && p.participant_id && x.participant_id === p.participant_id)
        || answers.find((x) => x.question_id === q.id && x.booking_id === p.booking_id && !x.participant_id);
      const keys = a ? parseJson(a.value, []) : [];
      for (const key of Array.isArray(keys) ? keys : []) {
        if (f.day && key !== f.day) continue;
        const s = splitOf(p);
        names.push({
          id: `${p.id}-${key}`, _href: p._href, date: key, day: dayLabel(q.field_type, key), last_name: p.last_name, first_name: p.first_name,
          persons: p.persons, company: p.company, title: p.title, number: p.number,
          split: s == null ? '' : (splitOpts.find((o) => o.key === s) || { label: s }).label, splitKey: s,
        });
      }
    }
    names.sort((a, b) => a.date.localeCompare(b.date) || String(a.last_name).localeCompare(String(b.last_name), 'de') || String(a.first_name).localeCompare(String(b.first_name), 'de'));
    // Übersicht je Tag
    const dates = [...new Set(names.map((n) => n.date))].sort();
    const overview = dates.map((d) => {
      const list = names.filter((n) => n.date === d);
      const row = { id: d, date: d, day: dayLabel(q.field_type, d), total: list.reduce((n, x) => n + x.persons, 0) };
      for (const o of splitOpts) row[`s_${o.key}`] = list.filter((x) => x.splitKey === o.key).reduce((n, x) => n + x.persons, 0);
      if (split) row.s_none = list.filter((x) => x.splitKey == null || !splitOpts.some((o) => o.key === x.splitKey)).reduce((n, x) => n + x.persons, 0);
      return row;
    });
    const unit = q.field_type === 'nights' ? 'Nacht' : 'Tag';
    const ovCols = [
      { key: 'date', label: 'Datum', type: 'date' }, { key: 'day', label: unit }, { key: 'total', label: 'Personen', type: 'int' },
      ...splitOpts.map((o) => ({ key: `s_${o.key}`, label: o.label, type: 'int' })),
      ...(split ? [{ key: 's_none', label: 'ohne Angabe', type: 'int' }] : []),
    ];
    const sumKeys = ovCols.filter((c) => c.type === 'int').map((c) => c.key);
    const nameCols = [
      { key: 'date', label: 'Datum', type: 'date' }, { key: 'day', label: unit }, { key: 'last_name', label: 'Nachname' }, { key: 'first_name', label: 'Vorname' },
      ...(names.some((n) => n.persons > 1) ? [{ key: 'persons', label: 'Personen', type: 'int' }] : []),
      ...(split ? [{ key: 'split', label: split.label }] : []),
      { key: 'company', label: 'Firma' }, { key: 'title', label: 'Veranstaltung' }, { key: 'number', label: 'Buchung' },
    ];
    return {
      tables: [
        { name: 'Übersicht', title: `${q.label}: Übersicht`, columns: ovCols, rows: overview, totals: overview.length ? reports.sum(overview, ovCols, sumKeys, 'Summe') : null },
        { name: 'Namen', title: `${q.label}: Namen`, columns: nameCols, rows: names },
      ],
      notes: q.field_type === 'nights' ? ['Nacht = Datum des Abends (Nacht vom angegebenen Tag auf den nächsten).'] : [],
    };
  },
};

/* ---------- Auszählung der Antworten ---------- */

const answerReport = {
  key: 'answers',
  label: 'Antworten auf Buchungsfragen',
  description: 'Auszählung je Frage und Antwort (Auswahl, Ja/Nein, Tage) und alle Antworten als Liste.',
  module: MODULE,
  order: 40,
  filters: ['period', 'day', 'event', 'occurrence', 'location', 'category', 'status'],
  extra: [{ key: 'question', label: 'Frage', options: async () => (await catalog()).map((q) => ({ value: q.id, label: qLabel(q) })) }],
  async run(f) {
    const occs = await reports.occurrences(f);
    const people = await require('../bookings/booking-reports').participantRows(occs, f);
    const bookingIds = [...new Set(people.map((p) => p.booking_id))];
    const answers = (await answersOf(bookingIds, f.extra.question ? [f.extra.question] : null))
      // nur Antworten aktiver Personen
      .filter((a) => !a.participant_id || people.some((p) => p.participant_id === a.participant_id));
    const cat = await catalog();
    const byBooking = new Map(people.map((p) => [p.booking_id, p]));
    const personOf = (a) => (a.participant_id ? people.find((p) => p.participant_id === a.participant_id) : null);
    // Auszählung
    const counts = [];
    const keys = [...new Set(answers.map((a) => a.question_key))];
    const order = cat.map((q) => q.question_key);
    keys.sort((a, b) => (order.indexOf(a) + 1 || 1e6) - (order.indexOf(b) + 1 || 1e6));
    for (const k of keys) {
      const list = answers.filter((a) => a.question_key === k);
      const q = cat.find((x) => x.question_key === k);
      const type = list[0].field_type;
      const label = list[0].label;
      const add = (answer, n) => counts.push({ id: `${k}-${answer}`, question: label, answer, count: n });
      if (type === 'boolean') {
        add('Ja', list.filter((a) => parseJson(a.value, false) === true).length);
        add('Nein', list.filter((a) => parseJson(a.value, false) !== true).length);
      } else if (type === 'select' || MULTI.includes(type)) {
        const vals = list.flatMap((a) => { const v = parseJson(a.value, null); return Array.isArray(v) ? v : v == null ? [] : [String(v)]; });
        const optKeys = DAY_TYPES.includes(type) ? [...new Set(vals)].sort() : [...(q ? q.options.map((o) => o.key) : []), ...new Set(vals)].filter((x, i, arr) => arr.indexOf(x) === i);
        for (const ok of optKeys) {
          const n = vals.filter((v) => v === ok).length;
          if (!n && DAY_TYPES.includes(type)) continue;
          const lbl = DAY_TYPES.includes(type) ? dayLabel(type, ok) : ((q && q.options.find((o) => o.key === ok)) || { label: ok }).label;
          add(lbl, n);
        }
      } else if (type === 'number') {
        add('beantwortet', list.length);
        counts.push({ id: `${k}-sum`, question: label, answer: 'Summe', count: list.reduce((s, a) => s + (Number(parseJson(a.value, 0)) || 0), 0), number: true });
      } else {
        add('beantwortet', list.length);
      }
    }
    const all = answers.map((a, i) => {
      const b = byBooking.get(a.booking_id);
      const p = personOf(a);
      return {
        id: `a${i}`, _href: b._href, title: b.title, first_date: b.first_date, number: b.number,
        person: p ? `${p.last_name} ${p.first_name}` : `Buchung (${b.booker || `${b.first_name} ${b.last_name}`})`, company: b.company,
        question: a.label, answer: cellText(a),
      };
    });
    return {
      tables: [
        { name: 'Auszählung', title: 'Auszählung', columns: [{ key: 'question', label: 'Frage' }, { key: 'answer', label: 'Antwort' }, { key: 'count', label: 'Anzahl', type: 'number' }], rows: counts },
        {
          name: 'Alle Antworten', title: 'Alle Antworten',
          columns: [{ key: 'title', label: 'Veranstaltung' }, { key: 'first_date', label: 'Beginn', type: 'date' }, { key: 'number', label: 'Buchung' },
            { key: 'person', label: 'Person' }, { key: 'company', label: 'Firma' }, { key: 'question', label: 'Frage' }, { key: 'answer', label: 'Antwort', type: 'wrap' }],
          rows: all,
        },
      ],
      notes: ['Antworten je Buchung zählen einmal je Buchung, Antworten je Person einmal je Person.'],
    };
  },
};

function register() {
  reports.registerColumns(columns);
  reports.registerReport(dayList);
  reports.registerReport(answerReport);
}

module.exports = { register };
