// Berichte: Module melden Berichte und zusätzliche Spalten an; das Modul reports zeigt sie mit Filtern an und
// exportiert sie (Excel, CSV, Druck). Ist ein Modul aus, fehlen seine Berichte und Spalten.
//
// registerReport({
//   key: 'occupancy', label: 'Auslastung', description, module: 'bookings', order: 10,
//   filters: ['period', 'day', 'event', 'occurrence', 'location', 'category', 'status'],   gemeinsame Filter (siehe FILTERS)
//   extra: [{ key, label, required, options: async () => [{ value, label }] }],               eigene Auswahlfilter
//   async run(f, ctx) → { tables: [{ name, title, columns: [{ key, label, type }], rows: [{ key: wert }], totals: { key: wert } }], notes: [] }
// })
// Spaltentypen: text | wrap | int | number | money (Cent) | percent (0–1) | date ('YYYY-MM-DD') | datetime
//
// registerColumns({ key, target: 'occurrence' | 'participant', module, async columns(ctx, rows) → [{ key, label, type }],
//   async values(rows, ctx) → { [row.id]: { key: wert } } })   weitere Spalten für Berichte mit Zeilen dieser Art
//   (Zeilen haben id; bei participant außerdem booking_id und participant_id, null bei Buchungen nach Anzahl).
//   Optional: async catalog() → [{ key, label, type, options: [Text], summary }] alle möglichen Spalten ohne Zeilen
//   (Auswahl in Listenvorlagen); summary: true = auf der Teilnehmerseite je Wert zählen.
const db = require('../db/pool');
const modules = require('./modules');
const time = require('./time');
const config = require('../config');

const reports = new Map();
const columnSets = [];

const KEY_RE = /^[a-z][a-z0-9_-]{0,49}$/;

function registerReport(r) {
  if (!r || !KEY_RE.test(r.key || '') || !r.label || typeof r.run !== 'function') throw new Error('Bericht braucht key, label und run');
  if (reports.has(r.key)) throw new Error(`Bericht ${r.key} ist doppelt angemeldet`);
  reports.set(r.key, { order: 100, filters: [], extra: [], description: '', ...r });
}

function registerColumns(c) {
  if (!c || !c.key || !['occurrence', 'participant'].includes(c.target) || typeof c.columns !== 'function' || typeof c.values !== 'function') {
    throw new Error('Spalten brauchen key, target, columns und values');
  }
  columnSets.push(c);
}

const on = (x) => !x.module || modules.isEnabled(x.module);
const list = () => [...reports.values()].filter(on).sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
const get = (key) => { const r = reports.get(key); return r && on(r) ? r : null; };

/* ---------- Filter ---------- */

// Status der Buchungen, die zählen
const STATUS_SETS = {
  confirmed: { label: 'Bestätigt', list: ['confirmed'] },
  expected: { label: 'Bestätigt und offen (eingegangen, angefragt, Zahlung offen)', list: ['confirmed', 'received', 'requested', 'pending'] },
  all: { label: 'Alle aktiven (auch Warteliste)', list: ['confirmed', 'received', 'requested', 'pending', 'waitlisted'] },
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[0-9a-f-]{36}$/i;
const today = () => time.todayIn(config.timezone);

/**
 * Filter aus der Adresse lesen. Beim ersten Aufruf (ohne Filter in der Adresse) beginnt der Zeitraum heute.
 * → { from, to, day, event, occurrence, location, category, status, statusList, extra: { key: wert } }
 */
function readFilters(report, q = {}) {
  const has = (k) => report.filters.includes(k);
  const fresh = !Object.keys(q).some((k) => k !== 'format');
  // „heute“: beweglich, z. B. in gespeicherten Ansichten
  const date = (v) => (v === 'heute' ? today() : DATE_RE.test(String(v || '')) ? String(v) : null);
  const id = (v) => (ID_RE.test(String(v || '')) ? String(v) : null);
  const f = {
    from: has('period') ? (fresh ? today() : date(q.from)) : null,
    to: has('period') ? date(q.to) : null,
    day: has('day') ? date(q.day) : null,
    event: has('event') ? id(q.event) : null,
    occurrence: has('occurrence') ? id(q.occurrence) : null,
    location: has('location') ? id(q.location) : null,
    category: has('category') && modules.isEnabled('categories') ? id(q.category) : null,
    status: has('status') ? (STATUS_SETS[q.status] ? q.status : 'confirmed') : 'confirmed',
    extra: {},
  };
  f.statusList = STATUS_SETS[f.status].list;
  for (const x of report.extra) f.extra[x.key] = q[x.key] != null && q[x.key] !== '' ? String(q[x.key]).slice(0, 100) : null;
  return f;
}

/** Filter wieder als Adresse (für Export-Links und gespeicherte Ansichten); relative: heutiges Datum als „heute“ */
function filterQuery(report, f, { relative = false } = {}) {
  const p = new URLSearchParams();
  const put = (k, v) => p.set(k, v == null ? '' : v);
  const rel = (d) => (relative && d && d === today() ? 'heute' : d);
  if (report.filters.includes('period')) { put('from', rel(f.from)); put('to', rel(f.to)); }
  for (const k of ['day', 'event', 'occurrence', 'location', 'category']) if (report.filters.includes(k) && f[k]) put(k, f[k]);
  if (report.filters.includes('status')) put('status', f.status);
  for (const x of report.extra) if (f.extra[x.key]) put(x.key, f.extra[x.key]);
  return p.toString();
}

/** Auswahllisten der Filter */
async function filterOptions(report) {
  const has = (k) => report.filters.includes(k);
  const out = { status: Object.entries(STATUS_SETS).map(([value, s]) => ({ value, label: s.label })), extra: {} };
  if (has('event') || has('occurrence')) {
    const [ev] = await db.query('SELECT id, title FROM events ORDER BY title');
    out.event = ev.map((e) => ({ value: e.id, label: e.title }));
  }
  if (has('occurrence')) {
    const [oc] = await db.query(
      `SELECT o.id, o.event_id, e.title, DATE_FORMAT(o.first_date, '%Y-%m-%d') AS first_date, DATE_FORMAT(o.last_date, '%Y-%m-%d') AS last_date
         FROM event_occurrences o JOIN events e ON e.id = o.event_id
        WHERE o.last_date >= DATE_SUB(CURDATE(), INTERVAL 2 YEAR) ORDER BY o.first_date DESC, e.title LIMIT 500`);
    out.occurrence = oc.map((o) => ({ value: o.id, event: o.event_id, label: `${time.formatDateRange(o.first_date, o.last_date)} · ${o.title}` }));
  }
  if (has('location')) {
    const [loc] = await db.query('SELECT id, parent_id, name FROM locations WHERE is_active = 1 ORDER BY name');
    // als Baum mit Einrückung
    const kids = (pid) => loc.filter((l) => (l.parent_id || null) === pid);
    const walk = (pid, depth) => kids(pid).flatMap((l) => [{ value: l.id, label: `${'\u00a0\u00a0'.repeat(depth)}${l.name}` }, ...walk(l.id, depth + 1)]);
    out.location = walk(null, 0);
  }
  if (has('category') && modules.isEnabled('categories')) {
    const [cat] = await db.query("SELECT id, label FROM categories WHERE entity_type = 'event' ORDER BY sort_order, label");
    out.category = cat.map((c) => ({ value: c.id, label: c.label }));
  }
  for (const x of report.extra) out.extra[x.key] = await x.options();
  return out;
}

/** Filter in Worten (Kopf von Druck und Excel) */
async function describeFilters(report, f, options) {
  const parts = [];
  const name = (list, v) => ((list || []).find((o) => o.value === v) || { label: v }).label.trim();
  if (report.filters.includes('period')) {
    if (f.from && f.to) parts.push(`Zeitraum ${time.formatDate(f.from)} bis ${time.formatDate(f.to)}`);
    else if (f.from) parts.push(`ab ${time.formatDate(f.from)}`);
    else if (f.to) parts.push(`bis ${time.formatDate(f.to)}`);
    else parts.push('alle Termine');
  }
  if (f.day) parts.push(`Tag ${time.formatDate(f.day, { weekday: true })}`);
  if (f.event) parts.push(`Veranstaltung: ${name(options.event, f.event)}`);
  if (f.occurrence) parts.push(`Termin: ${name(options.occurrence, f.occurrence)}`);
  if (f.location) parts.push(`Ort: ${name(options.location, f.location)}`);
  if (f.category) parts.push(`Kategorie: ${name(options.category, f.category)}`);
  if (report.filters.includes('status')) parts.push(`Buchungen: ${STATUS_SETS[f.status].label}`);
  for (const x of report.extra) if (f.extra[x.key]) parts.push(`${x.label}: ${name(options.extra[x.key], f.extra[x.key])}`);
  return parts.join(' · ');
}

/** Orte samt Unterorten */
async function locationTree(id) {
  const [rows] = await db.query(
    `WITH RECURSIVE t AS (SELECT id FROM locations WHERE id = ? UNION ALL SELECT l.id FROM locations l JOIN t ON l.parent_id = t.id)
     SELECT id FROM t`, [id]);
  return rows.map((r) => r.id);
}

/**
 * Termine nach den Filtern: [{ id, event_id, title, first_date, last_date, capacity, timezone, status, locations }]
 * (Zeitraum: Termine, die ihn berühren; Tag: Termine mit diesem Tag)
 */
async function occurrences(f) {
  const where = ['1 = 1'];
  const args = [];
  if (f.from) { where.push('o.last_date >= ?'); args.push(f.from); }
  if (f.to) { where.push('o.first_date <= ?'); args.push(f.to); }
  if (f.event) { where.push('o.event_id = ?'); args.push(f.event); }
  if (f.occurrence) { where.push('o.id = ?'); args.push(f.occurrence); }
  if (f.day) { where.push('EXISTS (SELECT 1 FROM event_occurrence_sessions s WHERE s.occurrence_id = o.id AND s.session_date = ?)'); args.push(f.day); }
  if (f.location) {
    where.push(`(EXISTS (SELECT 1 FROM event_occurrence_locations l WHERE l.occurrence_id = o.id AND l.location_id IN (?))
              OR EXISTS (SELECT 1 FROM event_occurrence_session_locations sl JOIN event_occurrence_sessions s ON s.id = sl.session_id
                          WHERE s.occurrence_id = o.id AND sl.location_id IN (?)))`);
    const ids = await locationTree(f.location);
    args.push(ids, ids);
  }
  if (f.category) { where.push('EXISTS (SELECT 1 FROM event_categories c WHERE c.event_id = o.event_id AND c.category_id = ?)'); args.push(f.category); }
  const [rows] = await db.query(
    `SELECT o.id, o.event_id, e.title, DATE_FORMAT(o.first_date, '%Y-%m-%d') AS first_date, DATE_FORMAT(o.last_date, '%Y-%m-%d') AS last_date,
            o.capacity, o.timezone, o.status
       FROM event_occurrences o JOIN events e ON e.id = o.event_id
      WHERE ${where.join(' AND ')} ORDER BY o.first_date, e.title LIMIT 2000`, args);
  if (rows.length) {
    const [locs] = await db.query(
      `SELECT ol.occurrence_id, l.name FROM event_occurrence_locations ol JOIN locations l ON l.id = ol.location_id
        WHERE ol.occurrence_id IN (?) ORDER BY ol.sort_order`, [rows.map((r) => r.id)]);
    for (const r of rows) r.locations = locs.filter((l) => l.occurrence_id === r.id).map((l) => l.name).join(', ');
  }
  return rows;
}

/** Zusätzliche Spalten anderer Module an Zeilen hängen → Spalten (rows werden ergänzt) */
async function extendRows(target, rows, ctx) {
  const added = [];
  for (const c of columnSets.filter((x) => x.target === target && on(x))) {
    const cols = await c.columns(ctx, rows);
    if (!cols.length) continue;
    const vals = rows.length ? await c.values(rows, ctx) : {};
    for (const r of rows) Object.assign(r, Object.fromEntries(cols.map((col) => [col.key, ((vals[r.id] || {})[col.key])])));
    added.push(...cols);
  }
  return added;
}

/** Alle möglichen Spalten der Module (ohne Zeilen), z. B. für Listenvorlagen */
async function columnCatalog(target) {
  const out = [];
  for (const c of columnSets.filter((x) => x.target === target && on(x) && typeof x.catalog === 'function')) out.push(...await c.catalog());
  return out;
}

/** Bericht ausführen → { tables, notes, describe, options } */
async function run(report, f) {
  const options = await filterOptions(report);
  const ctx = { tz: config.timezone, today: today(), options, extendRows };
  const missing = report.extra.filter((x) => x.required && !f.extra[x.key]);
  const result = missing.length
    ? { tables: [], notes: [`Bitte wählen: ${missing.map((x) => x.label).join(', ')}.`] }
    : await report.run(f, ctx);
  return { tables: result.tables || [], notes: result.notes || [], describe: await describeFilters(report, f, options), options };
}

/* ---------- Ausgabe ---------- */

const pct = (v) => `${Math.round(v * 100)} %`;
/** Wert als Text für Bildschirm und CSV */
function text(v, type) {
  if (v == null || v === '') return '';
  if (typeof v === 'string' && ['money', 'int', 'number', 'percent', 'datetime'].includes(type)) return v; // z. B. „Summe“
  if (type === 'money') return (v / 100).toLocaleString('de-AT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
  if (type === 'int') return Number(v).toLocaleString('de-AT');
  if (type === 'number') return Number(v).toLocaleString('de-AT', { maximumFractionDigits: 2 });
  if (type === 'percent') return pct(v);
  if (type === 'date') return DATE_RE.test(String(v)) ? time.formatDate(String(v)) : String(v);
  if (type === 'datetime') return require('./format').formatDateTime(v);
  return String(v);
}

/** Wert für CSV: Zahlen ohne Tausendertrennung mit Dezimalkomma (Excel liest sie als Zahl) */
function csvValue(v, type) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return text(v, type);
  if (type === 'money') return (v / 100).toFixed(2).replace('.', ',');
  if (type === 'percent') return `${String(Math.round(v * 1000) / 10).replace('.', ',')} %`;
  if (type === 'int' || type === 'number') return String(Math.round(v * 100) / 100).replace('.', ',');
  return text(v, type);
}

/** CSV (Semikolon, UTF-8 mit BOM für Excel); mehrere Tabellen untereinander */
function csv(result, title) {
  const q = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
  const blocks = result.tables.map((t) => {
    const lines = [];
    if (result.tables.length > 1) lines.push([t.title || t.name]);
    lines.push(t.columns.map((c) => c.label));
    for (const r of t.rows) lines.push(t.columns.map((c) => csvValue(r[c.key], c.type)));
    if (t.totals) lines.push(t.columns.map((c) => csvValue(t.totals[c.key], c.type)));
    return lines.map((l) => l.map(q).join(';')).join('\r\n');
  });
  return `\ufeff${[[title], [result.describe]].map((l) => l.map(q).join(';')).join('\r\n')}\r\n\r\n${blocks.join('\r\n\r\n')}\r\n`;
}

/** Excel-Datei: je Tabelle ein Blatt mit Titel und Filtern */
function xlsx(result, title) {
  const sheets = result.tables.map((t) => ({
    name: t.name || t.title || title,
    title: [t.title && t.title !== title ? `${title}: ${t.title}` : title, result.describe, `Stand ${require('./format').formatDateTime(new Date())}`],
    columns: t.columns.map((c) => ({ label: c.label, type: c.type, width: c.width })),
    rows: t.rows.map((r) => t.columns.map((c) => r[c.key])),
    totals: t.totals ? t.columns.map((c) => t.totals[c.key]) : null,
  }));
  return require('./xlsx').workbook(sheets, { tz: config.timezone });
}

/** Summen der Spalten (nur Zahlen); first: Text in der ersten Spalte */
function sum(rows, columns, keys, first = 'Summe') {
  const out = { [columns[0].key]: first };
  // leer, wenn keine Zeile einen Wert hat (z. B. „nicht erschienen“ an künftigen Tagen)
  for (const k of keys) out[k] = rows.some((r) => r[k] != null) ? rows.reduce((s, r) => s + (Number(r[k]) || 0), 0) : null;
  return out;
}

module.exports = {
  registerReport, registerColumns, list, get, readFilters, filterQuery, filterOptions, occurrences, extendRows, columnCatalog, run, text, csv, xlsx, sum,
  STATUS_SETS,
};
