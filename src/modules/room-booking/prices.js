// Preislisten für Räume: Preisart und Preiszeilen je Ort oder Kombination, mit den Preisgruppen und Zeilen des Moduls „Preise“.
// Die Liste eines Orts gilt für diesen Ort. Nur mit „gilt auch für Räume darin“ übernehmen sie Räume ohne eigene Liste:
// Der Preis eines ganzen Hauses ist nicht der Preis jedes Saals. Kombinationen haben immer ihre eigene.
// Ist das Modul „Preise“ aus, gibt es keine Preise, Räume sind dann nur auf Anfrage möglich.
const crypto = require('crypto');
const config = require('../../config');
const db = require('../../db/pool');
const { withTransaction } = require('../../db/pool');
const i18n = require('../../lib/i18n');
const modules = require('../../lib/modules');
const noteTr = require('../../lib/note-tr');
const time = require('../../lib/time');
const { ValidationError } = require('../../lib/errors');
const pricing = require('../pricing/pricing.service');
const pricingRepo = require('../pricing/pricing.repository');
const spans = require('../pricing/pricing.span');
const { DAYS } = require('./rules');

const MODES = { prices: 'Preise', free: 'Kostenlos', on_request: 'Preis auf Anfrage' };
const UNIT_KEYS = { hour: 'pricing.unit.hour', day: 'pricing.unit.day', flat: 'pricing.unit.flat', person: 'pricing.unit.event.day' };
const isEnabled = () => modules.isEnabled('pricing');

const COLS = ['price_group_id', 'unit', 'amount_cents', 'tax_rate', 'is_public', 'weekdays', 'time_from', 'time_until', 'length_unit', 'length_from', 'length_until',
  'booking_from', 'booking_until', 'booking_until_days', 'date_from', 'date_until', 'note', 'note_tr'];
const NONE = { mode: null, rows: [], from: null, own: false };
const num = (v) => (v == null ? null : Number(v));

/** Alle Preislisten laden → { own(id), forLocation(node), forCombination(id) } mit { mode, rows, from: Name des Orts, von dem sie kommt } */
async function load(lang = i18n.MAIN) {
  if (!isEnabled()) return { own: () => null, forLocation: () => NONE, forCombination: () => NONE };
  const [[lists], [rows]] = await Promise.all([db.query('SELECT * FROM room_pricing'), db.query(
    `SELECT p.*, TIME_FORMAT(p.time_from, '%H:%i') AS time_from, TIME_FORMAT(p.time_until, '%H:%i') AS time_until,
       DATE_FORMAT(p.booking_from, '%Y-%m-%d') AS booking_from, DATE_FORMAT(p.booking_until, '%Y-%m-%d') AS booking_until,
       DATE_FORMAT(p.date_from, '%Y-%m-%d') AS date_from, DATE_FORMAT(p.date_until, '%Y-%m-%d') AS date_until,
       g.label AS group_label, g.slug AS group_slug, g.sort_order AS group_sort
     FROM room_prices p JOIN price_groups g ON g.id = p.price_group_id ORDER BY p.pricing_id, p.sort_order`)]);
  const labels = lang === i18n.MAIN ? {} : await pricing.tr.forLang([...new Set(rows.map((r) => r.price_group_id))], lang);
  const by = new Map(lists.map((l) => [l.location_id || l.combination_id, { ...l, rows: [] }]));
  const byId = new Map([...by.values()].map((l) => [l.id, l]));
  for (const r of rows) {
    byId.get(r.pricing_id).rows.push({
      ...r, tax_rate: Number(r.tax_rate), length_from: num(r.length_from), length_until: num(r.length_until), is_public: !!r.is_public,
      group_label: (labels[r.price_group_id] && labels[r.price_group_id].label) || r.group_label,
    });
  }
  const view = (l, from) => ({ mode: l.mode, rows: l.mode === 'prices' ? l.rows : [], from, own: !from });
  const above = (n) => { const a = [...n.ancestors].reverse().find((x) => by.has(x.id) && by.get(x.id).for_inner); return a ? view(by.get(a.id), a.name) : NONE; };
  return {
    own: (id) => by.get(id) || null, above,
    forLocation: (n) => (by.has(n.id) ? view(by.get(n.id), null) : above(n)),
    forCombination: (id) => (by.has(id) ? view(by.get(id), null) : NONE),
  };
}

/* ---------- Texte ---------- */

const number = (n, lang) => Number(n).toLocaleString(i18n.locale(lang));
const money = (cents, lang) => i18n.money(cents, config.currency, lang);
const unitText = (unit, lang) => i18n.t(lang, UNIT_KEYS[unit]);

/** '12345' → 'Mo–Fr', '136' → 'Mo, Mi, Sa' */
function weekdaysText(days, lang) {
  const fmt = new Intl.DateTimeFormat(i18n.locale(lang), { weekday: 'short', timeZone: 'UTC' });
  const name = (d) => (lang === i18n.MAIN ? DAYS[d] : fmt.format(new Date(Date.UTC(2024, 0, Number(d))))); // 1.1.2024 war ein Montag
  const runs = [];
  for (const d of days) {
    const last = runs[runs.length - 1];
    if (last && Number(d) === Number(last[last.length - 1]) + 1) last.push(d); else runs.push([d]);
  }
  return runs.map((r) => (r.length > 2 ? `${name(r[0])}–${name(r[r.length - 1])}` : r.map(name).join(', '))).join(', ');
}

/** Bedingungen, die sagen, wann ein Preis gilt → [Text]; short: nur Wochentag und Uhrzeit (für Rechnungszeilen) */
function conditions(r, lang, { short = false } = {}) {
  const T = (key, vars) => i18n.t(lang, `pricing.cond.${key}`, vars);
  const pair = (key, from, until) => (from != null && until != null ? T(key, { from, until }) : from != null ? T(`${key}_from`, { from }) : until != null ? T(`${key}_until`, { until }) : null);
  const n = (v) => (v == null ? null : number(v, lang));
  const d = (v) => (v ? time.formatDate(v, { lang }) : null);
  return [
    r.weekdays && weekdaysText(r.weekdays, lang), pair('time', r.time_from, r.time_until),
    ...(short ? [] : [
      r.length_unit && pair(r.length_unit === 'day' ? 'days' : 'hours', n(r.length_from), n(r.length_until)), pair('season', d(r.date_from), d(r.date_until)),
      pair('booking', d(r.booking_from), d(r.booking_until)), r.booking_until_days != null && T('booking_days', { n: r.booking_until_days }),
    ]),
  ].filter(Boolean);
}

/** Kurzfassung einer Liste: „€ 2.000 pro Tag · € 300 pro Stunde“ oder „ab € 300 pro Stunde“; ohne Preis null */
function summary(p, lang, { publicOnly = false } = {}) {
  if (p.mode === 'free') return i18n.t(lang, 'form.free');
  const rows = p.rows.filter((r) => !publicOnly || r.is_public);
  if (!rows.length) return null;
  const text = (r) => `${money(r.amount_cents, lang)} ${unitText(r.unit, lang)}`;
  const plain = rows.length <= 2 && new Set(rows.map((r) => r.price_group_id)).size === 1 && new Set(rows.map((r) => r.unit)).size === rows.length && rows.every((r) => !conditions(r, lang).length);
  return plain ? rows.map(text).join(' · ') : i18n.t(lang, 'pricing.from_prefix') + text(rows.reduce((a, r) => (r.amount_cents < a.amount_cents ? r : a)));
}

/** Öffentliche Preiszeilen für die API */
const rowsToApi = (p, lang) => p.rows.filter((r) => r.is_public).map((r) => ({
  group: { key: r.group_slug, label: r.group_label }, unit: r.unit, unit_text: unitText(r.unit, lang), amount_cents: r.amount_cents,
  text: `${money(r.amount_cents, lang)} ${unitText(r.unit, lang)}`, tax_rate: r.tax_rate, conditions: conditions(r, lang), note: noteTr.pick(r.note, r.note_tr, lang).text,
}));

/* ---------- Berechnen ---------- */

/**
 * Preis für einen Zeitraum. p: Preisliste, group: Schlüssel der Preisgruppe (sonst die erste), internal: auch interne Preise
 * → { cents (null = auf Anfrage), group: { key, label (null bei nur einer Gruppe) } | null, lines, tax_rate, options: [{ key, label, cents }], needsPersons }
 */
function quote(p, span, { group = null, internal = false, lang = i18n.MAIN } = {}) {
  const none = { cents: null, group: null, lines: [], tax_rate: null, options: [], needsPersons: false };
  if (p.mode === 'free') return { ...none, cents: 0 };
  if (!p.rows.length) return none;
  const q = spans.quote(p.rows, span, { today: time.todayIn(config.timezone), publicOnly: !internal });
  const options = q.groups.map((g) => ({ key: g.key, label: g.label, cents: g.total }));
  const hit = group ? q.groups.find((g) => g.key === group) : q.groups[0];
  if (!hit) return { ...none, options, needsPersons: q.needsPersons };
  const lines = hit.lines.map(({ row, quantity, total }) => ({
    label: noteTr.pick(row.note, row.note_tr, lang).text || [row.unit === 'hour' ? i18n.t(lang, 'summary.hours', { n: number(quantity, lang) }) + ` × ${money(row.amount_cents, lang)}` : unitText(row.unit, lang), ...conditions(row, lang, { short: true })].join(', '),
    unit: row.unit, quantity, amount_cents: row.amount_cents, total_cents: total, tax_rate: row.tax_rate,
  }));
  const rates = [...new Set(lines.map((l) => l.tax_rate))];
  // Der Name der Preisgruppe sagt nur etwas, wenn es mehrere gibt
  const several = new Set(p.rows.filter((r) => internal || r.is_public).map((r) => r.price_group_id)).size > 1;
  return { cents: hit.total, group: { key: hit.key, label: several ? hit.label : null }, lines, tax_rate: rates.length === 1 ? rates[0] : null, options, needsPersons: q.needsPersons };
}

/** „inkl. 20 % USt.“, bei mehreren Sätzen „inkl. USt.“; ohne Betrag null */
function taxText(cents, rates, lang) {
  const list = [...new Set(rates.filter((r) => r != null).map(Number))];
  if (!(cents > 0) || !list.length) return null;
  return list.length === 1 ? i18n.t(lang, 'pricing.incl_vat', { rate: number(list[0], lang) }) : i18n.t(lang, 'form.incl_vat');
}

/** Steuersatz für einen frei vereinbarten Preis: der erste der Liste, sonst die Vorgabe */
const defaultTax = (p) => (p.rows.length ? p.rows[0].tax_rate : config.defaultTaxRate);

/* ---------- Preiszeilen einer Raumbuchung ---------- */

const LINE = ['label', 'unit', 'quantity', 'amount_cents', 'total_cents', 'tax_rate'];

async function saveLines(conn, bookingId, lines) {
  await conn.query('DELETE FROM room_booking_prices WHERE booking_id = ?', [bookingId]);
  if (lines.length) await conn.query(`INSERT INTO room_booking_prices (booking_id, sort_order, ${LINE.join(', ')}) VALUES ?`, [lines.map((l, i) => [bookingId, i, ...LINE.map((f) => (f === 'label' ? l.label.slice(0, 300) : l[f]))])]);
}

async function linesOf(bookingId, conn = db) {
  const [rows] = await conn.query(`SELECT ${LINE.join(', ')} FROM room_booking_prices WHERE booking_id = ? ORDER BY sort_order`, [bookingId]);
  return rows.map((l) => ({ ...l, quantity: Number(l.quantity), tax_rate: Number(l.tax_rate) }));
}

/* ---------- Formular ---------- */

/** Daten für die Preisseite. body: nach Fehlern die Eingaben */
async function form(id, body = null) {
  const own = (await load()).own(id);
  const saved = own ? own.rows : [];
  const rows = body ? pricing.rowIndexes(body).map((i) => ({ ...pricing.rawRow(body, i), ...pricing.rawSpan(body, i) }))
    : saved.map((r, i) => ({ ...pricing.rowToRaw(r, i), ...pricing.spanToRaw(r) }));
  const used = new Set(rows.map((r) => r.group));
  const groups = (await pricingRepo.listGroups()).filter((g) => g.is_active || used.has(g.id)).map((g) => ({ value: g.id, label: g.label + (g.is_active ? '' : ' – deaktiviert') }));
  const tax = pricing.rateToInput(config.defaultTaxRate);
  return {
    span: true, dateWindow: true, currency: config.currency, dayNames: DAYS, modeLabels: MODES, groups, rows,
    unitLabels: Object.fromEntries(spans.UNITS.map((u) => [u, unitText(u, i18n.MAIN)])),
    mode: body ? body.pricing_mode || '' : own ? own.mode : '', forInner: body ? body.for_inner === '1' : !!(own && own.for_inner),
    blank: { index: '__i__', id: '', group: groups[0] ? groups[0].value : '', amount: '', unit: 'day', tax, public: true, from: false, location: '', bfrom: '', buntil: '', bdays: '', dfrom: '', duntil: '', note: '',
      weekdays: [], tfrom: '', tuntil: '', lfrom: '', luntil: '', lunit: 'hour' },
  };
}

/** ref: { location_id } oder { combination_id }. Preisart leer = keine eigene Preisliste */
async function save(ref, body, user) {
  const [[col, entity]] = Object.entries(ref);
  const own = (await load()).own(entity);
  const mode = MODES[body.pricing_mode] ? body.pricing_mode : null;
  const { rows, errors } = pricing.readRows(body, { groups: await pricingRepo.listGroups(), tree: { byId: new Map() }, currentRows: own ? own.rows : [], dateWindow: true, units: spans.UNITS, span: true });
  if (mode === 'prices' && !rows.length && !Object.keys(errors).length) errors.pricing = 'Bitte mindestens einen Preis erfassen oder eine andere Preisart wählen.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  await withTransaction(async (conn) => {
    await conn.query(`DELETE FROM room_pricing WHERE ${col} = ?`, [entity]);
    if (!mode) return;
    const id = crypto.randomUUID();
    await conn.query('INSERT INTO room_pricing SET ?', [{ id, [col]: entity, mode, for_inner: body.for_inner === '1' ? 1 : 0, updated_by_user_id: user.id }]);
    if (rows.length) await conn.query(`INSERT INTO room_prices (id, pricing_id, ${COLS.join(', ')}, sort_order) VALUES ?`, [rows.map((r, i) => [r.id, id, ...COLS.map((c) => r[c]), i])]);
  });
}

module.exports = { MODES, isEnabled, load, summary, rowsToApi, quote, taxText, defaultTax, saveLines, linesOf, form, save, number };
