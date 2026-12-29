const crypto = require('crypto');
const noteTr = require('../../lib/note-tr');
const config = require('../../config');
const repo = require('./pricing.repository');
const calc = require('./pricing.calc');
const time = require('../../lib/time');
const locations = require('../locations/locations.service');
const { text, int, slugify, lengthErrors, SLUG_RE } = require('../../lib/input');
const { HttpError, ValidationError } = require('../../lib/errors');

const MODE_LABELS = { prices: 'Preise', free: 'Kostenlos', on_request: 'Preis auf Anfrage', external: 'Abrechnung außerhalb (Preis nur als Info)' };
const UNIT_LABELS = { piece: 'pro Stück', hour: 'pro Stunde', day: 'pro Tag', flat: 'pauschal' };
const db = require('../../db/pool');
const i18n = require('../../lib/i18n');

// Bezeichnung der Preisgruppe je Sprache; Beschreibung ist intern und bleibt deutsch
const tr = require('../../lib/translations').create({
  table: 'price_group_translations', idColumn: 'price_group_id', fields: { label: { max: 100 } },
});

/**
 * Einheiten in einer Sprache. Ziele mit eigenen Einheiten (z. B. Veranstaltungen: „pro Person“) haben
 * Schlüssel pricing.unit.<ziel>.<einheit>, sonst pricing.unit.<einheit>.
 */
function unitLabelsFor(target, lang) {
  const out = {};
  for (const u of Object.keys(UNIT_LABELS)) {
    const key = target.unitLabels && target.unitLabels[u] ? `pricing.unit.${target.type}.${u}` : `pricing.unit.${u}`;
    out[u] = i18n.isKey(key) ? i18n.t(lang, key) : (target.unitLabels || {})[u] || UNIT_LABELS[u];
  }
  return out;
}

/* ---------- Beträge ---------- */

const money = new Intl.NumberFormat('de-AT', { style: 'currency', currency: config.currency });
const formatMoney = (cents, lang = null) => (cents == null ? '' : lang && lang !== 'de' ? require('../../lib/i18n').money(cents, config.currency, lang) : money.format(cents / 100));
/** Betrag fürs Formular, z. B. 29000 → „290,00“ */
const centsToInput = (cents) => (cents == null ? '' : (cents / 100).toFixed(2).replace('.', ','));
const rateToInput = (r) => (r == null ? '' : String(Number(r)).replace('.', ','));
const formatRate = (r) => `${rateToInput(r)} %`;

/**
 * Betrag in Cent aus „290“, „290,50“, „1.290,50“, „290.50“, „€ 290“. → { value, error }
 */
function parseAmount(value) {
  let s = text(value);
  if (s == null) return { value: null, error: null };
  s = s.replace(/[€\s]/g, '').replace(/EUR/i, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (!/^\d+\.\d{1,2}$/.test(s)) s = s.replace(/\./g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return { value: null, error: 'Bitte einen Betrag wie 290 oder 290,50 eingeben.' };
  const cents = Math.round(Number(s) * 100);
  if (cents > 100000000) return { value: null, error: 'Der Betrag ist zu hoch.' };
  return { value: cents, error: null };
}

/** Steuersatz in Prozent, z. B. „20“ oder „7,7“. → { value, error } */
function parseRate(value) {
  const s = text(value);
  if (s == null) return { value: null, error: 'Bitte einen Steuersatz angeben (0 für steuerfrei).' };
  const t = s.replace('%', '').trim().replace(',', '.');
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(t) && t !== '100') return { value: null, error: 'Bitte einen Steuersatz wie 20 oder 7,7 eingeben.' };
  return { value: Number(t), error: null };
}

/* ---------- Preisgruppen ---------- */

function readGroupInput(body, existing) {
  const errors = {};
  const v = {};
  v.label = text(body.label);
  if (!v.label) errors.label = 'Bitte eine Bezeichnung angeben.';
  v.slug = (text(body.slug) || slugify(v.label || '')).toLowerCase();
  if (!v.slug || !SLUG_RE.test(v.slug)) errors.slug = 'Nur Kleinbuchstaben, Ziffern und einzelne Bindestriche.';
  v.description = text(body.description);
  Object.assign(errors, lengthErrors(v, { label: 100, slug: 100, description: 255 }));
  const sort = int(body.sort_order, { min: 0, max: 100000 });
  if (sort.error) errors.sort_order = sort.error;
  v.sort_order = sort.value;
  v.is_active = existing ? (body.is_active === '1' ? 1 : 0) : 1;
  const t = tr.read(body);
  Object.assign(errors, t.errors);
  return { values: v, errors, trValues: t.values };
}

const groupToForm = (g) => ({
  label: g.label, slug: g.slug, description: g.description || '', sort_order: String(g.sort_order), is_active: g.is_active ? '1' : '',
});

async function getGroupOr404(id) {
  const g = await repo.findGroup(id);
  if (!g) throw new HttpError(404, 'Preisgruppe nicht gefunden');
  return g;
}

async function createGroup(body, user) {
  const { values, errors, trValues } = readGroupInput(body, null);
  if (!errors.slug && (await repo.groupSlugExists(values.slug))) errors.slug = 'Dieses Kürzel gibt es schon.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) values.sort_order = await repo.nextGroupSortOrder();
  const id = crypto.randomUUID();
  await repo.insertGroup(id, values, user.id);
  await tr.save(db, id, trValues, user.id);
  return id;
}

async function updateGroup(id, body, user) {
  const existing = await getGroupOr404(id);
  const { values, errors, trValues } = readGroupInput(body, existing);
  if (!errors.slug && (await repo.groupSlugExists(values.slug, id))) errors.slug = 'Dieses Kürzel gibt es schon.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) values.sort_order = existing.sort_order;
  await repo.updateGroup(id, values, user.id);
  await tr.save(db, id, trValues, user.id);
}

async function removeGroup(id, lists) {
  await getGroupOr404(id);
  const n = (await repo.groupUsage(lists))[id] || 0;
  if (n) throw new ValidationError({ delete: `Die Gruppe wird in ${n} Preiszeile(n) verwendet. Deaktivieren Sie sie stattdessen.` });
  await repo.removeGroup(id);
}

/* ---------- Preiszeilen im Formular ---------- */

// Feldnamen je Zeile: pr<i>_id, _group, _amount, _unit, _tax, _public, _from, _location,
// _bfrom, _buntil, _bdays, _dfrom, _duntil, _note
const P = (i, f) => `pr${i}_${f}`;

/** Indizes der Zeilen im Formular, in Reihenfolge */
function rowIndexes(body) {
  const set = new Set();
  for (const k of Object.keys(body || {})) {
    const m = /^pr(\d+)_[a-z_]+$/.exec(k);
    if (m) set.add(Number(m[1]));
  }
  return [...set].sort((a, b) => a - b);
}

/** Zeile aus dem Formular als Rohtexte (für die erneute Anzeige) */
function rawRow(body, i) {
  const g = (f) => (body[P(i, f)] == null ? '' : String(Array.isArray(body[P(i, f)]) ? body[P(i, f)].slice(-1)[0] : body[P(i, f)]));
  return {
    index: i, id: g('id'), group: g('group'), amount: g('amount'), unit: g('unit') || 'piece', tax: g('tax'),
    public: g('public') === '1', from: g('from') === '1', location: g('location'), bfrom: g('bfrom'), buntil: g('buntil'), bdays: g('bdays'),
    dfrom: g('dfrom'), duntil: g('duntil'), note: g('note'),
    note_tr: Object.fromEntries(require('../../lib/i18n').others().map((l) => [l, g(`note_${l}`)])),
  };
}

/** Gespeicherte Zeile als Rohtexte */
const rowToRaw = (r, i) => ({
  index: i, id: r.id, group: r.price_group_id, amount: centsToInput(r.amount_cents), unit: r.unit, tax: rateToInput(r.tax_rate),
  public: !!r.is_public, from: !!r.is_from, location: r.location_id || '', bfrom: r.booking_from || '', buntil: r.booking_until || '',
  bdays: r.booking_until_days == null ? '' : String(r.booking_until_days), dfrom: r.date_from || '', duntil: r.date_until || '',
  note: r.note || '',
  note_tr: noteTr.parse(r.note_tr),
});

/* Zusätzliche Bedingungen für frei gewählte Zeiträume (pricing.span.js): _wd, _tfrom, _tuntil, _lfrom, _luntil, _lunit */

const rawSpan = (body, i) => ({
  weekdays: [].concat(body[P(i, 'wd')] || []).map(String), ...Object.fromEntries(['tfrom', 'tuntil', 'lfrom', 'luntil', 'lunit'].map((f) => [f, String([].concat(body[P(i, f)] || '').pop() || '')])),
});
const spanToRaw = (r) => ({
  weekdays: (r.weekdays || '').split('').filter(Boolean), tfrom: r.time_from || '', tuntil: r.time_until || '',
  lfrom: rateToInput(r.length_from), luntil: rateToInput(r.length_until), lunit: r.length_unit || 'hour',
});

/** → Spalten; Fehler kommen in msg */
function readSpanConditions(raw, msg) {
  const days = [...new Set(raw.weekdays.filter((d) => /^[1-7]$/.test(d)))].sort().join('');
  const clock = (v) => {
    const t = v ? time.parseTime(v) : null;
    if (v && !t) msg.push('Bitte Uhrzeiten wie 08:00 angeben.');
    return t;
  };
  const len = (v) => {
    const s = text(v);
    if (s == null) return null;
    const n = Number(s.replace(',', '.'));
    if (!(n > 0 && n <= 9000)) msg.push('Dauer: bitte eine Zahl über 0 angeben, z. B. 4 oder 2,5.');
    return n;
  };
  const out = { weekdays: days && days.length < 7 ? days : null, time_from: clock(raw.tfrom), time_until: clock(raw.tuntil), length_from: len(raw.lfrom), length_until: len(raw.luntil) };
  if (out.time_from && out.time_until && out.time_from >= out.time_until) msg.push('Uhrzeit: „bis“ muss nach „von“ liegen.');
  if (out.length_from != null && out.length_until != null && out.length_from > out.length_until) msg.push('Dauer: „bis“ ist kleiner als „ab“.');
  out.length_unit = out.length_from != null || out.length_until != null ? (raw.lunit === 'day' ? 'day' : 'hour') : null;
  return out;
}

const isBlank = (r) => !r.amount.trim() && !r.note.trim() && !r.bfrom && !r.buntil && !r.bdays.trim() && !r.dfrom && !r.duntil;

/**
 * Zeilen lesen und prüfen. ctx: { groups, tree, currentRows (gespeicherte Zeilen dieses Eintrags), dateWindow,
 * units: erlaubte Einheiten, span: Bedingungen für frei gewählte Zeiträume (Wochentage, Uhrzeit, Dauer) mitlesen }
 * → { rows, errors } mit Fehlern je Zeile unter pr<i>
 */
function readRows(body, { groups, tree, currentRows, dateWindow, units = calc.UNITS, span = false }) {
  const rows = [];
  const errors = {};
  const usedGroups = new Set(currentRows.map((r) => r.price_group_id));
  const usedLocs = new Set(currentRows.map((r) => r.location_id).filter(Boolean));
  const currentIds = new Set(currentRows.map((r) => r.id));
  const seen = new Set();
  for (const i of rowIndexes(body)) {
    const raw = rawRow(body, i);
    if (isBlank(raw)) continue;
    const msg = [];
    const g = groups.find((x) => x.id === raw.group);
    if (!g) msg.push('Bitte eine Preisgruppe wählen.');
    else if (!g.is_active && !usedGroups.has(g.id)) msg.push(`Die Preisgruppe ${g.label} ist deaktiviert.`);
    const amount = parseAmount(raw.amount);
    if (amount.error) msg.push(amount.error);
    else if (amount.value == null) msg.push('Bitte einen Betrag angeben.');
    if (!units.includes(raw.unit)) msg.push('Unbekannte Einheit.');
    const rate = parseRate(raw.tax);
    if (rate.error) msg.push(rate.error);
    let loc = null;
    if (raw.location) {
      const n = tree.byId.get(raw.location);
      if (!n) msg.push('Diesen Ort gibt es nicht.');
      else if (!n.is_active && !usedLocs.has(n.id)) msg.push(`Der Ort ${n.name} ist deaktiviert.`);
      else loc = n.id;
    }
    const date = (v, label) => {
      if (!v) return null;
      const d = time.parseDate(v);
      if (!d) msg.push(`${label}: bitte ein gültiges Datum angeben.`);
      return d;
    };
    const bfrom = date(raw.bfrom, 'Buchbar ab');
    const buntil = date(raw.buntil, 'Buchbar bis');
    if (bfrom && buntil && bfrom > buntil) msg.push('„Buchbar ab“ liegt nach „Buchbar bis“.');
    const bdays = int(raw.bdays, { min: 0, max: 3650 });
    if (bdays.error) msg.push(`Tage vor Beginn: ${bdays.error}`);
    const dfrom = dateWindow ? date(raw.dfrom, 'Termine ab') : null;
    const duntil = dateWindow ? date(raw.duntil, 'Termine bis') : null;
    if (dfrom && duntil && dfrom > duntil) msg.push('„Termine ab“ liegt nach „Termine bis“.');
    const note = text(raw.note);
    if (note && note.length > 255) msg.push('Hinweis: höchstens 255 Zeichen.');
    const ntr = noteTr.read(Object.fromEntries(Object.entries(raw.note_tr || {}).map(([l, v]) => [`n_${l}`, v])), (l) => `n_${l}`, { base: note, max: 255 });
    if (ntr.error) msg.push(ntr.error);
    const extra = span ? readSpanConditions(rawSpan(body, i), msg) : {};
    if (msg.length) { errors[`pr${i}`] = msg.join(' '); continue; }
    rows.push({
      id: currentIds.has(raw.id) && !seen.has(raw.id) ? (seen.add(raw.id), raw.id) : crypto.randomUUID(),
      price_group_id: g.id, unit: raw.unit, amount_cents: amount.value, tax_rate: rate.value, is_public: raw.public ? 1 : 0, is_from: raw.from ? 1 : 0,
      location_id: loc, booking_from: bfrom, booking_until: buntil, booking_until_days: bdays.value,
      date_from: dfrom, date_until: duntil, note, note_tr: ntr.json, ...extra,
    });
  }
  return { rows, errors };
}

/* ---------- Ausgabe ---------- */

/** Bedingungen einer Zeile als kurzer Text für die Verwaltung */
function conditionsText(r) {
  const parts = [];
  if (r.booking_from) parts.push(`buchbar ab ${time.formatDate(r.booking_from)}`);
  if (r.booking_until) parts.push(`buchbar bis ${time.formatDate(r.booking_until)}`);
  if (r.booking_until_days != null) parts.push(`buchbar bis ${r.booking_until_days} Tage vor Beginn`);
  if (r.date_from || r.date_until)
    parts.push(`für Termine ${r.date_from ? 'ab ' + time.formatDate(r.date_from) : ''}${r.date_from && r.date_until ? ' ' : ''}${r.date_until ? 'bis ' + time.formatDate(r.date_until) : ''}`);
  return parts.join(', ');
}

/** Ein Ergebnis von calc.effective() für API und Ansicht */
function priceOut(hit, { tree, unitLabels, groupLabels = {}, lang = null }) {
  const r = hit.row;
  const place = hit.place ? tree.byId.get(hit.place) : null;
  return {
    group: { key: r.group_slug, label: groupLabels[r.price_group_id] || r.group_label },
    location: place ? { id: place.id, name: place.name } : null,
    unit: r.unit,
    unit_label: unitLabels[r.unit],
    amount: r.amount_cents,
    amount_text: formatMoney(r.amount_cents, lang),
    total: hit.total,
    total_text: formatMoney(hit.total, lang),
    quantity: hit.quantity,
    tax_rate: r.tax_rate,
    net_amount: calc.netOf(r.amount_cents, r.tax_rate),
    valid_until: hit.valid_until,
    ...(() => { const n = noteTr.pick(r.note, r.note_tr, lang); return { note: n.text, fallback: n.fallback ? ['note'] : [] }; })(),
    is_from: !!r.is_from, // „ab“ vor dem Betrag zeigen
    is_public: r.is_public,
  };
}

module.exports = {
  tr, unitLabelsFor, MODE_LABELS, UNIT_LABELS, formatMoney, formatRate, centsToInput, rateToInput, parseAmount, parseRate,
  readGroupInput, groupToForm, getGroupOr404, createGroup, updateGroup, removeGroup,
  rowIndexes, rawRow, rowToRaw, rawSpan, spanToRaw, readRows, conditionsText, priceOut,
  loadTree: locations.loadTree,
};
