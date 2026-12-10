// Katalog externer Buchungssysteme (z. B. Partnerportal, Ticketshop). Die Buchungsart „Externes
// Buchungssystem“ einer Veranstaltung oder eines Termins verweist auf einen Eintrag. Ohne Adresse
// gibt es keinen Knopf, nur die Beschriftung (als Pill) und den Hinweistext.
const crypto = require('crypto');
const db = require('../../db/pool');
const i18n = require('../../lib/i18n');
const { text, int, lengthErrors } = require('../../lib/input');
const { HttpError, ValidationError } = require('../../lib/errors');

// Beschriftung und Hinweis je Sprache; der Name ist intern
const tr = require('../../lib/translations').create({
  table: 'booking_system_translations', idColumn: 'booking_system_id',
  fields: { label: { max: 100 }, note: { max: 1000 } },
});

const FIELDS = ['name', 'url', 'label', 'note', 'is_active', 'sort_order'];
const URL_RE = /^https?:\/\/[^\s]+$/i;

async function list() {
  const [rows] = await db.query('SELECT * FROM booking_systems ORDER BY sort_order, name');
  return rows;
}

async function find(id) {
  if (!id) return null;
  const [rows] = await db.query('SELECT * FROM booking_systems WHERE id = ?', [id]);
  return rows[0] || null;
}

/** Einträge je Id, Beschriftung und Hinweis in der Sprache (sonst Deutsch) → { id: Eintrag } */
async function byIds(ids, lang = i18n.MAIN) {
  ids = [...new Set(ids.filter(Boolean))];
  if (!ids.length) return {};
  const [rows] = await db.query('SELECT * FROM booking_systems WHERE id IN (?)', [ids]);
  const t = await tr.forLang(ids, i18n.pick(lang));
  return Object.fromEntries(rows.map((r) => [r.id, { ...r, ...tr.apply(r, t[r.id]).values }]));
}

/** Verwendung: Anzahl Veranstaltungen und Termine je Eintrag */
async function usage() {
  const [rows] = await db.query(
    `SELECT external_system_id AS id, COUNT(*) AS n FROM (
       SELECT external_system_id FROM event_booking WHERE external_system_id IS NOT NULL
       UNION ALL SELECT external_system_id FROM event_occurrence_booking WHERE external_system_id IS NOT NULL) x
     GROUP BY external_system_id`);
  return Object.fromEntries(rows.map((r) => [r.id, Number(r.n)]));
}

/** Link mit ersetzten Platzhaltern; null ohne Adresse */
function urlFor(system, o = {}) {
  if (!system || !system.url) return null;
  const map = { occurrence_id: o.id || '', event_slug: o.event_slug || o.slug || '', date: o.first_date || '' };
  return system.url.replace(/\{(occurrence_id|event_slug|date)\}/g, (m, k) => encodeURIComponent(map[k]));
}

/** Für die API und öffentliche Seiten */
function toApi(system, o) {
  if (!system) return null;
  return { id: system.id, name: system.name, label: system.label || null, note: system.note || null, url: urlFor(system, o) };
}

function readInput(body, existing) {
  const errors = {};
  const v = {
    name: text(body.name), url: text(body.url), label: text(body.label), note: text(body.note),
    is_active: existing ? (body.is_active === '1' ? 1 : 0) : 1,
  };
  if (!v.name) errors.name = 'Bitte einen Namen angeben.';
  if (v.url && !URL_RE.test(v.url)) errors.url = 'Bitte eine Adresse mit http:// oder https:// angeben.';
  if (!v.url && !v.label) errors.label = 'Ohne Adresse braucht es eine Beschriftung (sie erscheint statt des Knopfs).';
  Object.assign(errors, lengthErrors(v, { name: 100, url: 1000, label: 100, note: 1000 }));
  const sort = int(body.sort_order, { min: 0, max: 100000 });
  if (sort.error) errors.sort_order = sort.error;
  v.sort_order = sort.value;
  const t = tr.read(body);
  Object.assign(errors, t.errors);
  return { values: v, errors, trValues: t.values };
}

const toForm = (s) => ({
  name: s.name, url: s.url || '', label: s.label || '', note: s.note || '', sort_order: String(s.sort_order), is_active: s.is_active ? '1' : '',
});

async function getOr404(id) {
  const s = await find(id);
  if (!s) throw new HttpError(404, 'Buchungssystem nicht gefunden');
  return s;
}

async function create(body, user) {
  const { values, errors, trValues } = readInput(body, null);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) {
    const [[r]] = await db.query('SELECT COALESCE(MAX(sort_order), 0) + 10 AS n FROM booking_systems');
    values.sort_order = Number(r.n);
  }
  const id = crypto.randomUUID();
  await db.query(`INSERT INTO booking_systems (id, ${FIELDS.join(', ')}, updated_by_user_id) VALUES (?, ${FIELDS.map(() => '?').join(', ')}, ?)`,
    [id, ...FIELDS.map((f) => values[f]), user.id]);
  await tr.save(db, id, trValues, user.id);
  return id;
}

async function update(id, body, user) {
  const existing = await getOr404(id);
  const { values, errors, trValues } = readInput(body, existing);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) values.sort_order = existing.sort_order;
  await db.query(`UPDATE booking_systems SET ${FIELDS.map((f) => `${f} = ?`).join(', ')}, updated_by_user_id = ? WHERE id = ?`,
    [...FIELDS.map((f) => values[f]), user.id, id]);
  await tr.save(db, id, trValues, user.id);
}

async function remove(id) {
  await getOr404(id);
  const n = (await usage())[id] || 0;
  if (n) throw new ValidationError({ delete: `Das Buchungssystem ist bei ${n} Veranstaltung(en) bzw. Termin(en) eingestellt. Deaktivieren Sie es stattdessen.` });
  await db.query('DELETE FROM booking_systems WHERE id = ?', [id]);
}

module.exports = { tr, list, find, byIds, usage, urlFor, toApi, toForm, getOr404, create, update, remove };
