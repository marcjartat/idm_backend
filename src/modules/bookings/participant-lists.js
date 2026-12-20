// Listenvorlagen der Teilnehmerseite: Name, Spalten (oder alle), Bedingungen für Zeilen, Sortierung.
// Spalten: Grundspalten der Teilnehmenden (booking-reports) und Spalten anderer Module (lib/reports, catalog).
// Auf der Teilnehmerseite je Termin als Excel-Export, im Bericht „Teilnehmende“ als Filter „Liste“.
const crypto = require('crypto');
const db = require('../../db/pool');
const reports = require('../../lib/reports');
const { text } = require('../../lib/input');
const { BASE_COLUMNS } = require('./booking-reports');

const OPS = { filled: 'ist ausgefüllt', empty: 'ist leer', eq: 'ist gleich', ne: 'ist nicht', contains: 'enthält' };
const WITH_VALUE = ['eq', 'ne', 'contains'];
const MAX_FILTERS = 5;

const parse = (s, fallback) => { try { return s ? JSON.parse(s) : fallback; } catch (err) { return fallback; } };
const toList = (r) => ({ ...r, all_columns: !!r.all_columns, column_keys: parse(r.column_keys, []), row_filters: parse(r.row_filters, []) });

async function all() {
  const [rows] = await db.query('SELECT * FROM participant_lists ORDER BY sort_order, name');
  return rows.map(toList);
}

async function find(id) {
  const [rows] = await db.query('SELECT * FROM participant_lists WHERE id = ?', [id]);
  return rows[0] ? toList(rows[0]) : null;
}

/** Alle wählbaren Spalten: [{ key, label, type, options }] */
async function catalog() {
  const out = BASE_COLUMNS.filter((c) => !['title', 'first_date'].includes(c.key)).map((c) => ({ ...c }));
  for (const c of await reports.columnCatalog('participant')) if (!out.some((x) => x.key === c.key)) out.push(c);
  return out;
}

/** Formular lesen → { values, errors } */
function readInput(body, cat) {
  const keys = new Set(cat.map((c) => c.key));
  const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]).map(String);
  const values = {
    name: (text(body.name) || '').slice(0, 100),
    all_columns: body.all_columns === '1',
    column_keys: [...new Set(arr(body.column_keys).filter((k) => keys.has(k)))],
    sort_key: keys.has(String(body.sort_key || '')) ? String(body.sort_key) : null,
    sort_order: Math.max(-9999, Math.min(9999, parseInt(body.sort_order, 10) || 0)),
    row_filters: [],
  };
  const cols = arr(body.filter_column);
  const ops = arr(body.filter_op);
  const vals = arr(body.filter_value);
  cols.forEach((c, i) => {
    if (!keys.has(c) || !OPS[ops[i]]) return;
    const value = WITH_VALUE.includes(ops[i]) ? (text(vals[i]) || '').slice(0, 200) : '';
    if (WITH_VALUE.includes(ops[i]) && !value) return;
    if (values.row_filters.length < MAX_FILTERS) values.row_filters.push({ column: c, op: ops[i], value });
  });
  const errors = {};
  if (!values.name) errors.name = 'Bitte einen Namen eingeben.';
  if (!values.all_columns && !values.column_keys.length) errors.column_keys = 'Bitte mindestens eine Spalte wählen oder „Alle Spalten“.';
  return { values, errors };
}

async function save(id, v) {
  const data = [v.name, v.all_columns ? 1 : 0, JSON.stringify(v.column_keys), JSON.stringify(v.row_filters), v.sort_key, v.sort_order];
  if (id) {
    await db.query('UPDATE participant_lists SET name = ?, all_columns = ?, column_keys = ?, row_filters = ?, sort_key = ?, sort_order = ? WHERE id = ?', [...data, id]);
    return id;
  }
  const newId = crypto.randomUUID();
  await db.query('INSERT INTO participant_lists (name, all_columns, column_keys, row_filters, sort_key, sort_order, id) VALUES (?, ?, ?, ?, ?, ?, ?)', [...data, newId]);
  return newId;
}

async function remove(id) {
  await db.query('DELETE FROM participant_lists WHERE id = ?', [id]);
}

/** Bedingung in Worten */
function describeFilter(x, cat) {
  const col = cat.find((c) => c.key === x.column);
  return `${col ? col.label : x.column} ${OPS[x.op]}${WITH_VALUE.includes(x.op) ? ` „${x.value}“` : ''}`;
}

const norm = (v) => String(v || '').trim().toLocaleLowerCase('de');

/** Zeile passt zur Bedingung (Vergleich mit dem angezeigten Text, ohne Groß-/Kleinschreibung) */
function matches(cell, x) {
  const v = norm(cell);
  const want = norm(x.value);
  if (x.op === 'filled') return v !== '';
  if (x.op === 'empty') return v === '';
  if (x.op === 'eq') return v === want;
  if (x.op === 'ne') return v !== want;
  if (x.op === 'contains') return v.includes(want);
  return true;
}

/**
 * Vorlage auf Zeilen anwenden. columns: alle Spalten der Zeilen (Grundspalten und die der Module).
 * → { columns, rows } (Spalten, die es bei diesen Zeilen nicht gibt, fallen weg)
 */
function apply(list, columns, rows) {
  const byKey = new Map(columns.map((c) => [c.key, c]));
  const cell = (r, k) => reports.text(r[k], (byKey.get(k) || {}).type);
  const out = rows.filter((r) => list.row_filters.every((x) => matches(cell(r, x.column), x)));
  if (list.sort_key && byKey.has(list.sort_key)) {
    const k = list.sort_key;
    const num = ['int', 'number', 'money', 'percent'].includes(byKey.get(k).type);
    out.sort((a, b) => {
      const x = a[k];
      const y = b[k];
      if (x == null || x === '') return y == null || y === '' ? 0 : 1; // leere nach hinten
      if (y == null || y === '') return -1;
      return num ? Number(x) - Number(y) : String(x).localeCompare(String(y), 'de');
    });
  }
  const cols = list.all_columns ? columns : list.column_keys.map((k) => byKey.get(k)).filter(Boolean);
  return { columns: cols, rows: out };
}

module.exports = { OPS, WITH_VALUE, MAX_FILTERS, all, find, catalog, readInput, save, remove, describeFilter, apply };
