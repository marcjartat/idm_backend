// Anreden für Buchende und Teilnehmende. Gespeichert wird an der Buchung bzw. Person der Schlüssel
// (salutation_key), damit Auswertungen und Mails unabhängig von späteren Umbenennungen bleiben.
// Bezeichnung (Auswahl im Formular) und Briefanrede (Mails, Platzhalter {vorname} {nachname}) sind übersetzbar.
const crypto = require('crypto');
const db = require('../../db/pool');
const i18n = require('../../lib/i18n');
const modules = require('../../lib/modules');
const { text, int, slugify, lengthErrors, SLUG_RE } = require('../../lib/input');
const { HttpError, ValidationError } = require('../../lib/errors');

const tr = require('../../lib/translations').create({
  table: 'salutation_translations', idColumn: 'salutation_id', fields: { label: { max: 50 }, greeting: { max: 150 } },
});

const FIELDS = ['salutation_key', 'label', 'greeting', 'is_active', 'sort_order'];
const PLACEHOLDER_RE = /\{([^{}]*)\}/g;
const ALLOWED = ['vorname', 'nachname'];

const isEnabled = () => modules.isEnabled('salutations');

async function list() {
  const [rows] = await db.query('SELECT * FROM salutations ORDER BY sort_order, label');
  return rows;
}

async function find(id) {
  if (!id) return null;
  const [rows] = await db.query('SELECT * FROM salutations WHERE id = ?', [id]);
  return rows[0] || null;
}

async function getOr404(id) {
  const s = await find(id);
  if (!s) throw new HttpError(404, 'Anrede nicht gefunden');
  return s;
}

/** Anzahl Buchungen bzw. Personen je Schlüssel */
async function usage() {
  const [rows] = await db.query(
    `SELECT salutation AS k, COUNT(*) AS n FROM (
       SELECT salutation FROM bookings WHERE salutation IS NOT NULL
       UNION ALL SELECT salutation FROM booking_participants WHERE salutation IS NOT NULL) x GROUP BY salutation`);
  return Object.fromEntries(rows.map((r) => [r.k, Number(r.n)]));
}

/** Unbekannte Platzhalter in einer Briefanrede → Fehlertext oder null */
function placeholderError(s) {
  const bad = [...String(s || '').matchAll(PLACEHOLDER_RE)].map((m) => m[1]).filter((k) => !ALLOWED.includes(k));
  return bad.length ? `Unbekannter Platzhalter: {${bad[0]}}. Erlaubt sind {vorname} und {nachname}.` : null;
}

function readInput(body, existing) {
  const errors = {};
  const v = {
    label: text(body.label),
    greeting: text(body.greeting),
    salutation_key: (text(body.salutation_key) || '').toLowerCase(),
    is_active: existing ? (body.is_active === '1' ? 1 : 0) : 1,
  };
  if (!v.label) errors.label = 'Bitte eine Bezeichnung angeben.';
  if (!v.greeting) errors.greeting = 'Bitte eine Briefanrede angeben.';
  else if (placeholderError(v.greeting)) errors.greeting = placeholderError(v.greeting);
  if (!v.salutation_key) v.salutation_key = slugify(v.label).slice(0, 50).replace(/-+$/, '');
  if (!v.salutation_key || !SLUG_RE.test(v.salutation_key) || v.salutation_key.length > 50)
    errors.salutation_key = 'Nur Kleinbuchstaben, Ziffern und Bindestriche, höchstens 50 Zeichen.';
  Object.assign(errors, lengthErrors(v, { label: 50, greeting: 150 }));
  const sort = int(body.sort_order, { min: 0, max: 100000 });
  if (sort.error) errors.sort_order = sort.error;
  v.sort_order = sort.value;
  const t = tr.read(body);
  Object.assign(errors, t.errors);
  for (const [lang, vals] of Object.entries(t.values || {})) {
    const e = vals && vals.greeting ? placeholderError(vals.greeting) : null;
    if (e) errors[`tr_${lang}_greeting`] = e;
  }
  return { values: v, errors, trValues: t.values };
}

async function keyTaken(key, exceptId) {
  const [rows] = await db.query('SELECT id FROM salutations WHERE salutation_key = ? AND id <> ?', [key, exceptId || '']);
  return rows.length > 0;
}

const toForm = (s) => ({ label: s.label, greeting: s.greeting, salutation_key: s.salutation_key, sort_order: String(s.sort_order), is_active: s.is_active ? '1' : '' });

async function create(body, user) {
  const { values, errors, trValues } = readInput(body, null);
  if (!errors.salutation_key && (await keyTaken(values.salutation_key))) errors.salutation_key = 'Diesen Schlüssel gibt es schon.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) {
    const [[r]] = await db.query('SELECT COALESCE(MAX(sort_order), 0) + 10 AS n FROM salutations');
    values.sort_order = Number(r.n);
  }
  const id = crypto.randomUUID();
  await db.query(`INSERT INTO salutations (id, ${FIELDS.join(', ')}, updated_by_user_id) VALUES (?, ${FIELDS.map(() => '?').join(', ')}, ?)`,
    [id, ...FIELDS.map((f) => values[f]), user.id]);
  await tr.save(db, id, trValues, user.id);
  return id;
}

async function update(id, body, user) {
  const existing = await getOr404(id);
  const { values, errors, trValues } = readInput(body, existing);
  if (!errors.salutation_key && (await keyTaken(values.salutation_key, id))) errors.salutation_key = 'Diesen Schlüssel gibt es schon.';
  // Der Schlüssel steht an bestehenden Buchungen: nicht mehr ändern, sobald er verwendet wird
  if (!errors.salutation_key && values.salutation_key !== existing.salutation_key && (await usage())[existing.salutation_key])
    errors.salutation_key = 'Diese Anrede steht schon an Buchungen; der Schlüssel lässt sich nicht mehr ändern.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) values.sort_order = existing.sort_order;
  await db.query(`UPDATE salutations SET ${FIELDS.map((f) => `${f} = ?`).join(', ')}, updated_by_user_id = ? WHERE id = ?`,
    [...FIELDS.map((f) => values[f]), user.id, id]);
  await tr.save(db, id, trValues, user.id);
}

async function remove(id) {
  const s = await getOr404(id);
  const n = (await usage())[s.salutation_key] || 0;
  if (n) throw new ValidationError({ delete: `Diese Anrede steht an ${n} Buchung(en) bzw. Person(en). Deaktivieren Sie sie stattdessen.` });
  await db.query('DELETE FROM salutations WHERE id = ?', [id]);
}

/** Alle Anreden in einer Sprache: Map Schlüssel → { key, label, greeting, is_active } (Deutsch, wo die Übersetzung fehlt) */
async function byKey(lang = i18n.MAIN) {
  const rows = await list();
  const t = await tr.forLang(rows.map((r) => r.id), i18n.pick(lang));
  return new Map(rows.map((r) => [r.salutation_key, {
    key: r.salutation_key,
    label: (t[r.id] && t[r.id].label) || r.label,
    greeting: (t[r.id] && t[r.id].greeting) || r.greeting,
    is_active: !!r.is_active,
  }]));
}

/** Auswahl im Formular: [{ key, label }] der aktiven Anreden; null, wenn das Modul aus ist */
async function options(lang = i18n.MAIN) {
  if (!isEnabled()) return null;
  return [...(await byKey(lang)).values()].filter((s) => s.is_active).map((s) => ({ key: s.key, label: s.label }));
}

/** Briefanrede einer Person (ohne Komma); null ohne (bekannte) Anrede */
function greet(entry, firstName, lastName) {
  if (!entry) return null;
  return entry.greeting.replace(PLACEHOLDER_RE, (m, k) => (k === 'vorname' ? firstName || '' : k === 'nachname' ? lastName || '' : m))
    .replace(/\s+/g, ' ').trim();
}

module.exports = { tr, isEnabled, list, find, getOr404, usage, toForm, create, update, remove, byKey, options, greet };
