// Buchungsfragen: Katalog für die ganze Instanz, Auswahl je Veranstaltung (mit Pflicht), Antworten je Buchung bzw. Person.
// Formularfelder im Buchungsformular: bq_<k> (je Buchung), p<i>_bq<k> (je Person; i = self, 0, 1, …).
// API: options → fields: { booking: [...], participant: [...] }; senden: fields { key: wert } bzw. booker/participants[].fields.
const crypto = require('crypto');
const db = require('../../db/pool');
const i18n = require('../../lib/i18n');
const { text, int, toKey, lengthErrors, KEY_RE } = require('../../lib/input');
const { HttpError, ValidationError } = require('../../lib/errors');
const translations = require('../../lib/translations');
const time = require('../../lib/time');

const TYPES = {
  text: 'Kurzer Text', textarea: 'Langer Text', number: 'Zahl', boolean: 'Ja/Nein (Häkchen)',
  select: 'Auswahl (ein Wert)', multiselect: 'Mehrfachauswahl',
  days: 'Tage des Termins (z. B. Mittagessen)', nights: 'Nächte des Termins (z. B. Übernachtung)',
};
const SCOPES = { participant: 'je Person', booking: 'einmal je Buchung' };
// Wer nach dem Buchen ändern darf; die Redaktion darf immer. internal: nicht im Buchungsformular und für Kund:innen
// unsichtbar (Seite der Buchung, API, Mails), nur in der Verwaltung, auf der Teilnehmerseite und in Berichten
const EDIT_MODES = {
  booker: 'Buchende und Redaktion',
  staff: 'Nur Redaktion (beim Buchen gefragt, danach für Kund:innen nur lesbar)',
  internal: 'Nur intern (nicht im Buchungsformular, nur die Redaktion füllt sie aus)',
};
const WITH_OPTIONS = ['select', 'multiselect'];
// Tage bzw. Nächte des Termins zum Ankreuzen: Werte ergeben sich aus den Tagen des Termins (Schlüssel = Datum,
// bei Nächten das Datum des Abends). Nur bei Terminen mit mehreren Tagen gefragt.
const DAY_TYPES = ['days', 'nights'];
const MULTI = ['multiselect', ...DAY_TYPES];
const MAX = { text: 255, textarea: 2000 };

/* ---------- Auswahlwerte ---------- */

const parseJson = (s, fallback) => {
  if (s == null || s === '') return fallback;
  if (typeof s === 'object') return s;
  try { return JSON.parse(s); } catch (err) { return fallback; }
};

/** Zeilen „schlüssel | Bezeichnung“ oder nur „Bezeichnung“ → { options: [{ key, label }], error } */
function parseOptionLines(raw) {
  const options = [];
  for (const line of String(raw || '').split(/\r?\n/)) {
    const l = line.trim();
    if (!l) continue;
    const bar = l.indexOf('|');
    const label = (bar >= 0 ? l.slice(bar + 1) : l).trim();
    const key = (bar >= 0 ? l.slice(0, bar).trim().toLowerCase() : toKey(label)) || toKey(label);
    if (!label) return { options, error: `Zeile „${l}“: Bezeichnung fehlt.` };
    if (!KEY_RE.test(key) || key.length > 50) return { options, error: `Zeile „${l}“: Schlüssel nur aus Kleinbuchstaben, Ziffern und Unterstrichen, mit einem Buchstaben am Anfang.` };
    if (options.some((o) => o.key === key)) return { options, error: `Der Schlüssel „${key}“ kommt zweimal vor.` };
    if (label.length > 200) return { options, error: `Zeile „${l}“: höchstens 200 Zeichen.` };
    options.push({ key, label });
  }
  return { options, error: null };
}

const optionLines = (options) => (options || []).map((o) => `${o.key} | ${o.label}`).join('\n');

/** Übersetzung der Auswahlwerte: Zeilen „schlüssel | Bezeichnung“ → { key: label } oder null */
function parseOptionTr(raw) {
  const out = {};
  for (const line of String(raw || '').split(/\r?\n/)) {
    const bar = line.indexOf('|');
    if (bar < 0) continue;
    const key = line.slice(0, bar).trim().toLowerCase();
    const label = line.slice(bar + 1).trim();
    if (key && label) out[key] = label.slice(0, 200);
  }
  return Object.keys(out).length ? out : null;
}

const tr = translations.create({
  table: 'booking_question_translations', idColumn: 'question_id',
  fields: { label: { max: 200 }, help: { max: 500 }, options: { json: true, parse: (raw) => parseOptionTr(raw) } },
});

/** Frage in einer Sprache: label, help und Auswahlwerte übersetzt (Deutsch, wo nichts übersetzt ist) */
function localize(q, t) {
  const opts = parseJson(q.options, []);
  if (!t) return { ...q, options: opts };
  const to = parseJson(t.options, {}) || {};
  return {
    ...q, label: t.label || q.label, help: t.help || q.help,
    options: opts.map((o) => ({ key: o.key, label: to[o.key] || o.label })),
  };
}

/* ---------- Tage und Nächte ---------- */

/** Bezeichnung eines Tags bzw. einer Nacht (Schlüssel = Datum) in einer Sprache */
function dayLabel(type, key, lang = i18n.MAIN) {
  const d = time.formatDate(key, { weekday: true, lang });
  if (type !== 'nights') return d;
  return i18n.t(lang, 'bq.night', { from: d, to: time.formatDate(time.addDays(key, 1), { weekday: true, lang }) });
}

/** Tage eines Termins, sortiert ['2027-03-09', …] */
async function occurrenceDates(occurrenceId) {
  const [rows] = await db.query('SELECT DISTINCT session_date AS d FROM event_occurrence_sessions WHERE occurrence_id = ? ORDER BY session_date', [occurrenceId]);
  return rows.map((r) => (r.d instanceof Date ? r.d.toISOString().slice(0, 10) : String(r.d)));
}

/** Schlüssel der Werte: Tage = Tage des Termins; Nächte = jede Nacht vom ersten bis zum vorletzten Kalendertag */
function dayKeys(type, dates) {
  if (dates.length < 2) return [];
  if (type === 'days') return dates;
  const out = [];
  for (let d = dates[0]; d < dates[dates.length - 1]; d = time.addDays(d, 1)) out.push(d);
  return out;
}

/* ---------- Katalog ---------- */

async function list() {
  const [rows] = await db.query('SELECT * FROM booking_questions ORDER BY sort_order, label');
  return rows.map((r) => ({ ...r, options: parseJson(r.options, []) }));
}

async function getOr404(id) {
  const [rows] = await db.query('SELECT * FROM booking_questions WHERE id = ?', [id]);
  if (!rows[0]) throw new HttpError(404, 'Frage nicht gefunden');
  return { ...rows[0], options: parseJson(rows[0].options, []) };
}

/** { [id]: { events, answers } } */
async function usage() {
  const [ev] = await db.query('SELECT question_id AS id, COUNT(*) AS n FROM event_booking_questions GROUP BY question_id');
  const [an] = await db.query('SELECT question_id AS id, COUNT(*) AS n FROM booking_answers WHERE question_id IS NOT NULL GROUP BY question_id');
  const out = {};
  for (const r of ev) (out[r.id] = out[r.id] || { events: 0, answers: 0 }).events = Number(r.n);
  for (const r of an) (out[r.id] = out[r.id] || { events: 0, answers: 0 }).answers = Number(r.n);
  return out;
}

function readInput(body, existing) {
  const errors = {};
  const v = {
    label: text(body.label),
    help: text(body.help),
    field_type: TYPES[body.field_type] ? body.field_type : null,
    scope: SCOPES[body.scope] ? body.scope : null,
    edit_mode: EDIT_MODES[body.edit_mode] ? body.edit_mode : 'booker',
    question_key: (text(body.question_key) || toKey(body.label || '')).toLowerCase(),
    is_active: existing ? (body.is_active === '1' ? 1 : 0) : 1,
  };
  if (!v.label) errors.label = 'Bitte eine Bezeichnung angeben.';
  if (!v.field_type) errors.field_type = 'Bitte eine Art wählen.';
  if (!v.scope) errors.scope = 'Bitte wählen, ob je Person oder je Buchung gefragt wird.';
  if (!v.question_key || !KEY_RE.test(v.question_key) || v.question_key.length > 50) {
    errors.question_key = 'Kleinbuchstaben, Ziffern und Unterstriche, mit einem Buchstaben am Anfang, höchstens 50 Zeichen.';
  }
  Object.assign(errors, lengthErrors(v, { label: 200, help: 500 }));
  let options = [];
  if (WITH_OPTIONS.includes(v.field_type)) {
    const p = parseOptionLines(body.options);
    options = p.options;
    if (p.error) errors.options = p.error;
    else if (options.length < 2) errors.options = 'Bitte mindestens zwei Werte angeben, einen je Zeile.';
    else if (options.length > 50) errors.options = 'Höchstens 50 Werte.';
  }
  v.options = WITH_OPTIONS.includes(v.field_type) ? JSON.stringify(options) : null;
  const sort = int(body.sort_order, { min: 0, max: 100000 });
  if (sort.error) errors.sort_order = sort.error;
  v.sort_order = sort.value;
  const t = tr.read(body);
  Object.assign(errors, t.errors);
  for (const [lang, vals] of Object.entries(t.values || {})) {
    if (!vals || !vals.options) continue;
    if (!WITH_OPTIONS.includes(v.field_type)) { vals.options = null; continue; }
    const unknown = Object.keys(vals.options).filter((k) => !options.some((o) => o.key === k));
    if (unknown.length) errors[`tr_${lang}_options`] = `Unbekannter Schlüssel: ${unknown[0]}. Bitte die Schlüssel der deutschen Werte verwenden.`;
  }
  return { values: v, errors, trValues: t.values };
}

async function keyTaken(key, exceptId) {
  const [rows] = await db.query('SELECT id FROM booking_questions WHERE question_key = ? AND id <> ?', [key, exceptId || '']);
  return rows.length > 0;
}

const FIELDS = ['question_key', 'label', 'help', 'field_type', 'scope', 'edit_mode', 'options', 'is_active', 'sort_order'];

async function create(body, user) {
  const { values, errors, trValues } = readInput(body, null);
  if (!errors.question_key && (await keyTaken(values.question_key))) errors.question_key = 'Diesen Schlüssel gibt es schon.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) {
    const [[r]] = await db.query('SELECT COALESCE(MAX(sort_order), 0) + 10 AS n FROM booking_questions');
    values.sort_order = Number(r.n);
  }
  const id = crypto.randomUUID();
  await db.query(`INSERT INTO booking_questions (id, ${FIELDS.join(', ')}, updated_by_user_id) VALUES (?, ${FIELDS.map(() => '?').join(', ')}, ?)`,
    [id, ...FIELDS.map((f) => values[f]), user.id]);
  await tr.save(db, id, trValues, user.id);
  return id;
}

async function update(id, body, user) {
  const existing = await getOr404(id);
  const { values, errors, trValues } = readInput(body, existing);
  if (!errors.question_key && (await keyTaken(values.question_key, id))) errors.question_key = 'Diesen Schlüssel gibt es schon.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) values.sort_order = existing.sort_order;
  await db.query(`UPDATE booking_questions SET ${FIELDS.map((f) => `${f} = ?`).join(', ')}, updated_by_user_id = ? WHERE id = ?`,
    [...FIELDS.map((f) => values[f]), user.id, id]);
  await tr.save(db, id, trValues, user.id);
}

async function remove(id) {
  await getOr404(id);
  const u = (await usage())[id] || { events: 0, answers: 0 };
  if (u.events || u.answers) {
    throw new ValidationError({ delete: `Wird verwendet (${u.events} Veranstaltung(en), ${u.answers} Antwort(en)). Bitte deaktivieren statt löschen.` });
  }
  await db.query('DELETE FROM booking_questions WHERE id = ?', [id]);
}

const toForm = (q) => ({
  label: q.label, help: q.help || '', field_type: q.field_type, scope: q.scope, edit_mode: q.edit_mode, question_key: q.question_key,
  options: optionLines(q.options), sort_order: String(q.sort_order), is_active: q.is_active ? '1' : '',
});

/** Übersetzungen fürs Formular; Auswahlwerte als Zeilen „schlüssel | Bezeichnung“ (fehlende mit leerer Bezeichnung) */
function trFormOf(stored, body, options) {
  const f = tr.form(stored, body);
  for (const lang of Object.keys(f)) {
    if (body) { f[lang].options = body[`tr_${lang}_options`] || ''; continue; }
    const have = parseJson(stored && stored[lang] && stored[lang].options, {}) || {};
    f[lang].options = (options || []).map((o) => `${o.key} | ${have[o.key] || ''}`).join('\n');
  }
  return f;
}

/* ---------- Auswahl an der Veranstaltung ---------- */

async function forEvents(eventIds, { activeOnly = false } = {}) {
  const out = Object.fromEntries(eventIds.map((id) => [id, []]));
  if (!eventIds.length) return out;
  const [rows] = await db.query(
    `SELECT e.event_id, e.is_required, q.* FROM event_booking_questions e JOIN booking_questions q ON q.id = e.question_id
      WHERE e.event_id IN (?)${activeOnly ? ' AND q.is_active = 1' : ''} ORDER BY q.sort_order, q.label`, [eventIds]);
  for (const r of rows) out[r.event_id].push({ ...r, options: parseJson(r.options, []) });
  return out;
}

async function eventForm(entity, body) {
  const catalog = await list();
  const current = entity && entity.id ? (await forEvents([entity.id]))[entity.id] : [];
  const byId = new Map(current.map((c) => [c.id, c]));
  return {
    rows: catalog.filter((q) => q.is_active || byId.has(q.id)).map((q) => ({
      id: q.id, label: q.label + (q.is_active ? '' : ' (deaktiviert)'), type: TYPES[q.field_type], scope: SCOPES[q.scope],
      on: body ? body[`bq_${q.id}`] === '1' : byId.has(q.id),
      required: body ? body[`bq_${q.id}_req`] === '1' : !!(byId.get(q.id) || {}).is_required,
    })),
  };
}

async function readEvent(body) {
  if (body.bq_present !== '1') return { values: undefined, errors: {} };
  const catalog = await list();
  const items = catalog.filter((q) => body[`bq_${q.id}`] === '1').map((q) => ({ question_id: q.id, is_required: body[`bq_${q.id}_req`] === '1' ? 1 : 0 }));
  return { values: { items }, errors: {} };
}

async function saveEvent(conn, eventId, values) {
  if (!values) return;
  await conn.query('DELETE FROM event_booking_questions WHERE event_id = ?', [eventId]);
  if (values.items.length) {
    await conn.query('INSERT INTO event_booking_questions (event_id, question_id, is_required) VALUES ?',
      [values.items.map((x) => [eventId, x.question_id, x.is_required])]);
  }
}

async function copyEvent(conn, fromId, toId) {
  await conn.query('INSERT INTO event_booking_questions (event_id, question_id, is_required) SELECT ?, question_id, is_required FROM event_booking_questions WHERE event_id = ?', [toId, fromId]);
}

/* ---------- Buchungsformular ---------- */

/**
 * Fragen eines Termins (von der Veranstaltung) → { booking: [...], participant: [...] } oder null. persons: false = nur Anzahl.
 * admin: auch Fragen „nur intern“ (Buchen in der Verwaltung, Ändern durch die Redaktion)
 */
async function bookingFormData(occurrence, { persons = true, admin = false } = {}) {
  let qs = (await forEvents([occurrence.event_id], { activeOnly: true }))[occurrence.event_id];
  if (!admin) qs = qs.filter((q) => q.edit_mode !== 'internal');
  const dates = qs.some((q) => DAY_TYPES.includes(q.field_type)) && occurrence.id ? await occurrenceDates(occurrence.id) : [];
  qs = qs.filter((q) => !DAY_TYPES.includes(q.field_type) || dayKeys(q.field_type, dates).length);
  const t = await tr.allFor(qs.map((q) => q.id));
  const items = qs.map((q, k) => {
    const item = {
      k, id: q.id, key: q.question_key, label: q.label, help: q.help, type: q.field_type, scope: q.scope,
      options: q.options, required: !!q.is_required, mode: q.edit_mode, translations: t[q.id] || {},
    };
    if (DAY_TYPES.includes(q.field_type)) {
      const keys = dayKeys(q.field_type, dates);
      item.options = keys.map((key) => ({ key, label: dayLabel(q.field_type, key) }));
      // Beschriftung je Sprache wie bei übersetzten Auswahlwerten (translations[lang].options)
      item.translations = { ...item.translations };
      for (const lang of i18n.active().filter((l) => l !== i18n.MAIN)) {
        item.translations[lang] = { ...(item.translations[lang] || {}), options: Object.fromEntries(keys.map((key) => [key, dayLabel(q.field_type, key, lang)])) };
      }
    }
    return item;
  });
  const data = { booking: items.filter((q) => q.scope === 'booking'), participant: persons ? items.filter((q) => q.scope === 'participant') : [] };
  return data.booking.length || data.participant.length ? data : null;
}

/** Frage in der Sprache des Formulars */
const shown = (q, lang) => localize(q, lang && lang !== i18n.MAIN ? q.translations[lang] : null);

/** Anzeigetext einer Antwort; yes/no: Texte für Ja/Nein */
function displayOf(q, value, { yes = 'Ja', no = 'Nein' } = {}) {
  if (value == null) return null;
  if (q.type === 'boolean') return value ? yes : no;
  if (q.type === 'select') return (q.options.find((o) => o.key === value) || { label: value }).label;
  if (MULTI.includes(q.type)) return value.map((k) => (q.options.find((o) => o.key === k) || { label: k }).label).join(', ');
  return String(value);
}

/** Eine Antwort aus dem Formular lesen → { value, error } (value null = keine Antwort) */
function readAnswer(raw, q, { required, T }) {
  const label = q.label;
  let value = null;
  let error = null;
  const one = Array.isArray(raw) ? raw[raw.length - 1] : raw;
  if (q.type === 'text' || q.type === 'textarea') {
    value = q.type === 'text' ? text(one) : (one == null ? '' : String(one)).replace(/\r\n/g, '\n').trim() || null;
    if (value && value.length > MAX[q.type]) error = T('bq.err.too_long', { label, max: MAX[q.type] });
  } else if (q.type === 'number') {
    const s = text(one);
    if (s) {
      const n = Number(s.replace(/\s/g, '').replace(',', '.'));
      if (!Number.isFinite(n) || Math.abs(n) > 1e12) error = T('bq.err.number', { label });
      else value = n;
    }
  } else if (q.type === 'boolean') {
    value = one === '1' || one === 'true'; // nicht angehakt = Nein (wird gespeichert)
  } else if (q.type === 'select') {
    const s = text(one);
    if (s) {
      if (q.options.some((o) => o.key === s)) value = s;
      else error = T('bq.err.option', { label });
    }
  } else if (MULTI.includes(q.type)) {
    const list = (Array.isArray(raw) ? raw : raw == null || raw === '' ? [] : [raw]).map((x) => String(x).trim()).filter(Boolean);
    const keys = [...new Set(list)];
    if (keys.some((k) => !q.options.some((o) => o.key === k))) error = T('bq.err.option', { label });
    else if (keys.length) value = q.options.filter((o) => keys.includes(o.key)).map((o) => o.key); // Reihenfolge wie im Katalog
  }
  if (!error && required && (q.type === 'boolean' ? value !== true : value == null)) error = T(q.type === 'boolean' ? 'bq.err.check' : 'bq.err.required', { label });
  return { value, error };
}

/** Formular lesen. ctx: { data, participants, lang, admin } (Verwaltung: Pflicht gilt nicht) */
async function bookingRead(body, { data, participants, lang = i18n.MAIN, admin = false }) {
  const T = (key, vars) => i18n.t(lang, key, vars);
  const errors = {};
  const answer = (q, raw) => {
    const s = shown(q, lang);
    const r = readAnswer(raw, s, { required: q.required && !admin, T });
    return { q, value: r.value, error: r.error };
  };
  const booking = data.booking.map((q) => {
    const a = answer(q, body[`bq_${q.k}`]);
    if (a.error) errors[`fields.${q.key}`] = a.error;
    return a;
  });
  const persons = participants.map((p) => {
    const list = data.participant.map((q) => answer(q, body[`p${p.index}_bq${q.k}`]));
    const errs = list.filter((a) => a.error).map((a) => a.error);
    if (errs.length) errors[`p${p.index}`] = errs.join(' ');
    return list;
  });
  return { values: { booking, persons }, errors };
}

async function bookingSave(conn, booking, participantIds, values) {
  const rows = [];
  const add = (a, participantId) => {
    if (a.value == null) return;
    rows.push([crypto.randomUUID(), booking.id, participantId, a.q.id, a.q.key, a.q.label, a.q.type,
      JSON.stringify(a.value), displayOf(a.q, a.value), a.q.k]);
  };
  for (const a of values.booking) add(a, null);
  values.persons.forEach((list, i) => list.forEach((a) => add(a, participantIds[i])));
  if (rows.length) {
    await conn.query('INSERT INTO booking_answers (id, booking_id, participant_id, question_id, question_key, label, field_type, value, display, sort_order) VALUES ?', [rows]);
  }
}

/* ---------- Ausgabe ---------- */

/**
 * Antworten einer Buchung: [{ key, label, type, value, text, participant_id }].
 * lang: Bezeichnungen und Auswahlwerte übersetzt, soweit die Frage noch besteht; sonst wie gespeichert (Deutsch).
 * forCustomer: ohne Antworten auf Fragen „nur intern“ (Seite der Buchung, API, Mails)
 */
async function answersFor(bookingId, lang = i18n.MAIN, { forCustomer = false } = {}) {
  lang = i18n.pick(lang);
  const [rows] = await db.query(
    `SELECT a.*, q.options AS q_options, q.edit_mode AS q_mode FROM booking_answers a LEFT JOIN booking_questions q ON q.id = a.question_id
      WHERE a.booking_id = ?${forCustomer ? " AND (q.edit_mode IS NULL OR q.edit_mode <> 'internal')" : ''}
      ORDER BY a.participant_id IS NOT NULL, a.sort_order`, [bookingId]);
  const t = lang !== i18n.MAIN ? await tr.forLang([...new Set(rows.filter((r) => r.question_id).map((r) => r.question_id))], lang) : {};
  const T = (key) => i18n.t(lang, key);
  return rows.map((r) => {
    const value = parseJson(r.value, null);
    let label = r.label;
    let txt = r.display;
    if (DAY_TYPES.includes(r.field_type) && Array.isArray(value)) {
      txt = value.map((k) => dayLabel(r.field_type, k, lang)).join(', ');
      if (r.question_id && lang !== i18n.MAIN) label = localize({ label: r.label, help: null, options: null }, t[r.question_id]).label;
    } else if (r.question_id && (lang !== i18n.MAIN || r.field_type === 'boolean')) {
      const q = localize({ label: r.label, help: null, options: r.q_options }, t[r.question_id]);
      label = q.label;
      txt = displayOf({ type: r.field_type, options: q.options }, value, { yes: T('bq.yes'), no: T('bq.no') }) || r.display;
    }
    return { key: r.question_key, label, type: r.field_type, value, text: txt, participant_id: r.participant_id, internal: r.q_mode === 'internal' };
  });
}

/** Seite der Buchenden: { booking: [...], persons: [{ participant, answers }] } oder null (ohne interne Antworten) */
async function grouped(booking, participants, lang = i18n.MAIN, { forCustomer = true } = {}) {
  const all = await answersFor(booking.id, lang, { forCustomer });
  if (!all.length) return null;
  return {
    booking: all.filter((a) => !a.participant_id),
    persons: participants.map((p) => ({ participant: p, answers: all.filter((a) => a.participant_id === p.id) })).filter((g) => g.answers.length),
  };
}

/** Verwaltung: alle Antworten und ob es Fragen je Buchung zum Ändern gibt (dann auch ohne Antworten) */
async function adminData(booking, participants) {
  const g = await grouped(booking, participants, i18n.MAIN, { forCustomer: false });
  const editable = booking.event_id ? !!(await bookingEditData(booking)) : false;
  if (!g && !editable) return null;
  return { ...(g || { booking: [], persons: [] }), editable, bookingId: booking.id };
}

/* ---------- Angaben zur Buchung ändern (Verwaltung) ---------- */

/** Fragen je Buchung zum Ändern (alle, auch „nur intern“) → { booking: [...], participant: [] } oder null */
async function bookingEditData(booking) {
  if (!booking.event_id) return null;
  const all = await bookingFormData({ id: booking.occurrence_id, event_id: booking.event_id }, { persons: false, admin: true });
  return all && all.booking.length ? { booking: all.booking, participant: [] } : null;
}

/** Bisherige Antworten je Buchung als Formularwerte (Felder bq_<k>) */
async function bookingEditForm(booking, data) {
  const [rows] = await db.query('SELECT question_key, value FROM booking_answers WHERE booking_id = ? AND participant_id IS NULL', [booking.id]);
  const form = {};
  for (const q of data.booking) {
    const r = rows.find((x) => x.question_key === q.key);
    const v = r ? parseJson(r.value, null) : null;
    if (v == null) continue;
    form[`bq_${q.k}`] = q.type === 'boolean' ? (v ? '1' : '') : Array.isArray(v) ? v.map(String) : String(v);
  }
  return form;
}

/** Antworten je Buchung ersetzen (Pflicht gilt nicht) → geändert? Antworten auf andere Fragen bleiben */
async function bookingEditSave(booking, data, body, user) {
  const r = await bookingRead(body, { data, participants: [], admin: true });
  if (Object.keys(r.errors).length) throw new ValidationError(r.errors);
  const list = r.values.booking;
  const keys = list.map((a) => a.q.key);
  let changed = false;
  await db.withTransaction(async (conn) => {
    const [old] = await conn.query('SELECT question_key, value FROM booking_answers WHERE booking_id = ? AND participant_id IS NULL AND question_key IN (?)', [booking.id, keys]);
    const before = Object.fromEntries(old.map((x) => [x.question_key, JSON.stringify(parseJson(x.value, null))]));
    changed = list.some((a) => (a.value == null ? null : JSON.stringify(a.value)) !== (before[a.q.key] === undefined ? null : before[a.q.key]));
    if (!changed) return;
    await conn.query('DELETE FROM booking_answers WHERE booking_id = ? AND participant_id IS NULL AND question_key IN (?)', [booking.id, keys]);
    await bookingSave(conn, booking, [], { booking: list, persons: [] });
    await conn.query('UPDATE bookings SET updated_at = CURRENT_TIMESTAMP(3), updated_by_user_id = ? WHERE id = ?', [user.id, booking.id]);
  });
  return changed;
}

/** GET …/bookings/options */
function apiOptions(data, lang = i18n.MAIN) {
  const out = (q) => {
    const s = shown(q, lang);
    return {
      key: s.key, label: s.label, help: s.help || null, type: s.type, required: s.required,
      // nach dem Buchen über den Link bzw. PATCH …/participants/:id änderbar (nur Fragen je Person, Einstellung „Buchende und Redaktion“)
      editable: q.scope === 'participant' && q.mode === 'booker',
      options: WITH_OPTIONS.includes(s.type) || DAY_TYPES.includes(s.type) ? s.options.map((o) => ({ key: o.key, label: o.label })) : null,
    };
  };
  return { booking: data.booking.map(out), participant: data.participant.map(out) };
}

/** Antworten aus JSON ({ schlüssel: wert }) in Formularfelder prefix<k> */
function putJson(body, prefix, list, values) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) return;
  for (const q of list) {
    if (!Object.prototype.hasOwnProperty.call(values, q.key)) continue; // nicht angegeben: bleibt (beim Ändern der bisherige Wert)
    const v = values[q.key];
    const name = `${prefix}${q.k}`;
    delete body[name];
    if (v == null) continue; // null: keine Antwort
    if (q.type === 'boolean') { if (v === true || v === 'true' || v === 1 || v === '1') body[name] = '1'; continue; }
    if (Array.isArray(v)) body[name] = v.filter((x) => x != null && typeof x !== 'object').map(String);
    else if (typeof v !== 'object') body[name] = String(v);
  }
}

/** JSON → Formularfelder: fields { key: wert } (Buchung), booker.fields bzw. participants[].fields (je Person) */
function fromJson(json, body, filesIn, data) {
  putJson(body, 'bq_', data.booking, json.fields);
  const booker = json.booker && typeof json.booker === 'object' ? json.booker : {};
  putJson(body, 'pself_bq', data.participant, booker.fields);
  (Array.isArray(json.participants) ? json.participants : []).forEach((p, i) => putJson(body, `p${i}_bq`, data.participant, p && p.fields));
}

/* ---------- Person ändern (Buchung verwalten) ---------- */

/**
 * Fragen je Person mit den bisherigen Antworten als Formularwerte (Felder pe_bq<k>) oder null.
 * admin: alle Fragen; sonst nur die, die Buchende ändern dürfen (andere Antworten bleiben unverändert)
 */
async function editForm(booking, participant, { admin = false } = {}) {
  if (!booking.event_id) return null;
  const all = await bookingFormData({ id: booking.occurrence_id, event_id: booking.event_id }, { admin });
  const own = all ? all.participant.filter((q) => admin || q.mode === 'booker') : [];
  if (!own.length) return null;
  const data = { booking: [], participant: own };
  const [rows] = await db.query('SELECT question_key, value FROM booking_answers WHERE booking_id = ? AND participant_id = ?', [booking.id, participant.id]);
  const form = {};
  for (const q of data.participant) {
    const r = rows.find((x) => x.question_key === q.key);
    const v = r ? parseJson(r.value, null) : null;
    if (v == null) continue;
    form[`pe_bq${q.k}`] = q.type === 'boolean' ? (v ? '1' : '') : Array.isArray(v) ? v.map(String) : String(v);
  }
  return { data, form };
}

async function editRead(body, { data, lang, admin }) {
  const r = await bookingRead(body, { data, participants: [{ index: 'e' }], lang, admin });
  return { values: r.values.persons[0], errors: r.errors.pe ? { pe: r.errors.pe } : {} };
}

/** Antworten dieser Fragen ersetzen (Antworten auf Fragen, die nicht mehr gestellt werden, bleiben) → geändert? */
async function editSave(conn, booking, participant, list) {
  if (!list || !list.length) return false;
  const keys = list.map((a) => a.q.key);
  const [old] = await conn.query('SELECT question_key, value FROM booking_answers WHERE booking_id = ? AND participant_id = ? AND question_key IN (?)', [booking.id, participant.id, keys]);
  const before = Object.fromEntries(old.map((r) => [r.question_key, JSON.stringify(parseJson(r.value, null))]));
  const changed = list.some((a) => (a.value == null ? null : JSON.stringify(a.value)) !== (before[a.q.key] === undefined ? null : before[a.q.key]));
  if (!changed) return false;
  await conn.query('DELETE FROM booking_answers WHERE booking_id = ? AND participant_id = ? AND question_key IN (?)', [booking.id, participant.id, keys]);
  await bookingSave(conn, booking, [participant.id], { booking: [], persons: [list] });
  return true;
}

const editJson = (json, body, data) => putJson(body, 'pe_bq', data.participant, json.fields);

/** GET /api/bookings/:token: { booking: [...], participants: [{ participant_id, answers }] } */
async function apiData(booking, participants, lang) {
  const all = await answersFor(booking.id, lang, { forCustomer: true });
  if (!all.length) return null;
  const strip = ({ participant_id: pid, internal, ...a }) => a; // eslint-disable-line no-unused-vars
  return {
    booking: all.filter((a) => !a.participant_id).map(strip),
    participants: participants.map((p) => ({ participant_id: p.id, answers: all.filter((a) => a.participant_id === p.id).map(strip) })).filter((g) => g.answers.length),
  };
}

/** Für Mails ({{angaben}}): HTML-Liste in einer Sprache, leer ohne Antworten */
async function mailHtml(bookingId, participants, lang, escapeHtml) {
  const all = await answersFor(bookingId, lang, { forCustomer: true });
  if (!all.length) return '';
  const li = (a) => `<li>${escapeHtml(a.label)}: ${escapeHtml(a.text)}</li>`;
  let html = '';
  const own = all.filter((a) => !a.participant_id);
  if (own.length) html += `<ul>${own.map(li).join('')}</ul>`;
  for (const p of participants) {
    const list = all.filter((a) => a.participant_id === p.id);
    if (list.length) html += `<p><b>${escapeHtml(`${p.first_name} ${p.last_name}`)}:</b></p><ul>${list.map(li).join('')}</ul>`;
  }
  return html;
}

module.exports = {
  TYPES, SCOPES, EDIT_MODES, WITH_OPTIONS, DAY_TYPES, MULTI, dayLabel, dayKeys, occurrenceDates, parseJson, tr, localize, list, getOr404, usage, create, update, remove, toForm, trFormOf,
  forEvents, eventForm, readEvent, saveEvent, copyEvent,
  bookingFormData, bookingRead, bookingSave, answersFor, editForm, editRead, editSave, editJson, grouped, adminData, bookingEditData, bookingEditForm, bookingEditSave, apiOptions, fromJson, apiData, mailHtml, displayOf,
};
