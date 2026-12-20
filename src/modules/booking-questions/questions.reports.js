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

// Auf der Teilnehmerseite je Wert zählen (z. B. Essen, Zimmerart)
const SUMMARY = ['select', 'boolean'];
const optionsOf = (q) => (q.field_type === 'boolean' ? ['Ja', 'Nein'] : q.field_type === 'select' || q.field_type === 'multiselect' ? q.options.map((o) => o.label) : []);

const columns = {
  key: 'booking-questions', target: 'participant', module: MODULE,
  async columns(ctx, rows) {
    const all = await answersOf([...new Set(rows.map((r) => r.booking_id))]);
    ctx.bqAnswers = all;
    // Alle Fragen, die an den Veranstaltungen der Termine gestellt werden (auch ohne Antwort, z. B. Partnernummer),
    // dazu Fragen mit Antworten (z. B. inzwischen entfernte); in der Reihenfolge des Katalogs, gelöschte hinten
    const occIds = [...new Set(rows.map((r) => r.occurrence_id).filter(Boolean))];
    const [asked] = occIds.length ? await db.query(
      `SELECT DISTINCT q.question_key, q.label, q.field_type FROM event_occurrences o
         JOIN event_booking_questions e ON e.event_id = o.event_id JOIN booking_questions q ON q.id = e.question_id
        WHERE o.id IN (?)`, [occIds]) : [[]];
    const cat = await catalog();
    const order = cat.map((q) => q.question_key);
    const info = (k) => cat.find((q) => q.question_key === k) || asked.find((q) => q.question_key === k) || all.find((x) => x.question_key === k);
    const keys = [...new Set([...asked.map((q) => q.question_key), ...all.map((x) => x.question_key)])]
      .sort((x, y) => (order.indexOf(x) + 1 || 1e6) - (order.indexOf(y) + 1 || 1e6));
    return keys.map((k) => {
      const q = info(k);
      return { key: `bq_${k}`, label: q.label, type: 'wrap', summary: SUMMARY.includes(q.field_type) };
    });
  },
  /** Alle Fragen des Katalogs, für Listenvorlagen */
  async catalog() {
    return (await catalog()).map((q) => ({ key: `bq_${q.question_key}`, label: qLabel(q), type: 'wrap', options: optionsOf(q), summary: SUMMARY.includes(q.field_type) }));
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

// Ohne Frage: jede Person zählt an allen Tagen bzw. in allen Nächten ihres Termins
const ALL = {
  all_days: { label: 'Alle Tage des Termins (jede Person)', field_type: 'days', all: true },
  all_nights: { label: 'Alle Nächte des Termins (jede Person)', field_type: 'nights', all: true },
};

const dayList = {
  key: 'day-list',
  label: 'Tagesliste (Essen, Übernachtung …)',
  description: 'Je Tag bzw. Nacht des Termins die Personen, z. B. für Küche oder Hotel, aufgeteilt nach einer Auswahl (z. B. Essenspräferenz, Zimmerart). Grundlage: alle Tage bzw. Nächte des Termins oder eine Frage der Art „Tage“/„Nächte“ (nur angehakte). Mit Namensliste.',
  module: MODULE,
  order: 30,
  filters: ['period', 'day', 'event', 'occurrence', 'location', 'category', 'status'],
  extra: [
    {
      key: 'question', label: 'Tage', required: true,
      options: async () => [...Object.entries(ALL).map(([value, x]) => ({ value, label: x.label })),
        ...(await catalog(DAY_TYPES)).map((q) => ({ value: q.id, label: `Frage: ${qLabel(q)} (${q.field_type === 'nights' ? 'angehakte Nächte' : 'angehakte Tage'})` }))],
    },
    { key: 'split', label: 'Aufteilen nach', options: async () => (await catalog(['select', 'boolean'])).map((q) => ({ value: q.id, label: qLabel(q) })) },
    // z. B. „keine Übernachtung“ bei einer Auswahl zur Zimmerart nicht mitzählen
    {
      key: 'exclude', label: 'Ohne',
      options: async () => (await catalog(['select'])).flatMap((q) => q.options.map((o) => ({ value: `${q.id}:${o.key}`, label: `${q.label}: ${o.label}` }))),
    },
  ],
  async run(f) {
    // Alle Tage bzw. Nächte des Termins (jede Person) oder eine Frage der Art Tage/Nächte (nur angehakte)
    const q = ALL[f.extra.question] ? { id: null, ...ALL[f.extra.question] } : (await catalog(DAY_TYPES)).find((x) => x.id === f.extra.question);
    if (!q) return { tables: [], notes: ['Bitte wählen, welche Tage zählen.'] };
    const split = f.extra.split ? (await catalog(['select', 'boolean'])).find((x) => x.id === f.extra.split) : null;
    const occs = await reports.occurrences(f);
    const people = await require('../bookings/booking-reports').participantRows(occs, f);
    const qIds = [q.id, split && split.id].filter(Boolean);
    const answers = qIds.length ? await answersOf([...new Set(people.map((p) => p.booking_id))], qIds) : [];
    const [exQ, exKey] = String(f.extra.exclude || '').split(':');
    const excluded = (key) => !!(split && exQ === split.id && key === exKey);
    const datesOf = {};
    for (const o of occs) datesOf[o.id] = await service.occurrenceDates(o.id);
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
      let keys;
      if (q.all) {
        const dates = datesOf[p.occurrence_id] || [];
        keys = q.field_type === 'days' ? dates : service.dayKeys('nights', dates);
      } else {
        const a = answers.find((x) => x.question_id === q.id && x.booking_id === p.booking_id && p.participant_id && x.participant_id === p.participant_id)
          || answers.find((x) => x.question_id === q.id && x.booking_id === p.booking_id && !x.participant_id);
        keys = a ? parseJson(a.value, []) : [];
      }
      const s = splitOf(p);
      if (excluded(s)) continue;
      for (const key of Array.isArray(keys) ? keys : []) {
        if (f.day && key !== f.day) continue;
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
    ].filter((c) => !(c.key.startsWith('s_') && excluded(c.key.slice(2))));
    const head = q.all ? `${split ? split.label : 'Personen'} je ${unit}` : q.label;
    const sumKeys = ovCols.filter((c) => c.type === 'int').map((c) => c.key);
    const nameCols = [
      { key: 'date', label: 'Datum', type: 'date' }, { key: 'day', label: unit }, { key: 'last_name', label: 'Nachname' }, { key: 'first_name', label: 'Vorname' },
      ...(names.some((n) => n.persons > 1) ? [{ key: 'persons', label: 'Personen', type: 'int' }] : []),
      ...(split ? [{ key: 'split', label: split.label }] : []),
      { key: 'company', label: 'Firma' }, { key: 'title', label: 'Veranstaltung' }, { key: 'number', label: 'Buchung' },
    ];
    return {
      tables: [
        { name: 'Übersicht', title: `${head}: Übersicht`, columns: ovCols, rows: overview, totals: overview.length ? reports.sum(overview, ovCols, sumKeys, 'Summe') : null },
        { name: 'Namen', title: `${head}: Namen`, columns: nameCols, rows: names },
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
