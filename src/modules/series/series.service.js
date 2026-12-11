// Reihen gleichartiger Veranstaltungen. Eine Veranstaltung gehört zu höchstens einer Reihe
// (event_series_members). Die Erweiterung „series“ zeigt die Auswahl im Formular, liefert in der API
// series { id, key, name, events } (die anderen veröffentlichten Veranstaltungen der Reihe) und filtert
// Listen über ?series=schluessel (auch /api/occurrences, über die Filter der Veranstaltungen).
const crypto = require('crypto');
const db = require('../../db/pool');
const i18n = require('../../lib/i18n');
const { text, int, slugify, lengthErrors, SLUG_RE } = require('../../lib/input');
const { HttpError, ValidationError } = require('../../lib/errors');

const tr = require('../../lib/translations').create({
  table: 'event_series_translations', idColumn: 'series_id', fields: { name: { max: 150 } },
});

const FIELDS = ['series_key', 'name', 'is_active', 'sort_order'];

async function list() {
  const [rows] = await db.query('SELECT * FROM event_series ORDER BY sort_order, name');
  return rows;
}

async function find(id) {
  if (!id) return null;
  const [rows] = await db.query('SELECT * FROM event_series WHERE id = ?', [id]);
  return rows[0] || null;
}

/** Anzahl Veranstaltungen je Reihe */
async function usage() {
  const [rows] = await db.query('SELECT series_id AS id, COUNT(*) AS n FROM event_series_members GROUP BY series_id');
  return Object.fromEntries(rows.map((r) => [r.id, Number(r.n)]));
}

/** Veranstaltungen einer Reihe (für die Verwaltung, alle Status) */
async function eventsOf(seriesId) {
  const [rows] = await db.query(
    `SELECT e.id, e.title, e.slug, e.status FROM event_series_members m JOIN events e ON e.id = m.event_id
     WHERE m.series_id = ? ORDER BY e.title`, [seriesId]);
  return rows;
}

async function seriesIdOf(eventId) {
  if (!eventId) return null;
  const [rows] = await db.query('SELECT series_id FROM event_series_members WHERE event_id = ?', [eventId]);
  return rows[0] ? rows[0].series_id : null;
}

function readInput(body, existing) {
  const errors = {};
  const v = {
    name: text(body.name),
    series_key: (text(body.series_key) || '').toLowerCase(),
    is_active: existing ? (body.is_active === '1' ? 1 : 0) : 1,
  };
  if (!v.name) errors.name = 'Bitte einen Namen angeben.';
  if (!v.series_key) v.series_key = slugify(v.name).slice(0, 64).replace(/-+$/, '');
  if (!v.series_key || !SLUG_RE.test(v.series_key) || v.series_key.length > 64)
    errors.series_key = 'Nur Kleinbuchstaben, Ziffern und Bindestriche, höchstens 64 Zeichen.';
  Object.assign(errors, lengthErrors(v, { name: 150 }));
  const sort = int(body.sort_order, { min: 0, max: 100000 });
  if (sort.error) errors.sort_order = sort.error;
  v.sort_order = sort.value;
  const t = tr.read(body);
  Object.assign(errors, t.errors);
  return { values: v, errors, trValues: t.values };
}

async function keyTaken(key, exceptId) {
  const [rows] = await db.query('SELECT id FROM event_series WHERE series_key = ? AND id <> ?', [key, exceptId || '']);
  return rows.length > 0;
}

const toForm = (s) => ({ name: s.name, series_key: s.series_key, sort_order: String(s.sort_order), is_active: s.is_active ? '1' : '' });

async function getOr404(id) {
  const s = await find(id);
  if (!s) throw new HttpError(404, 'Reihe nicht gefunden');
  return s;
}

async function create(body, user) {
  const { values, errors, trValues } = readInput(body, null);
  if (!errors.series_key && (await keyTaken(values.series_key))) errors.series_key = 'Diesen Schlüssel gibt es schon.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) {
    const [[r]] = await db.query('SELECT COALESCE(MAX(sort_order), 0) + 10 AS n FROM event_series');
    values.sort_order = Number(r.n);
  }
  const id = crypto.randomUUID();
  await db.query(`INSERT INTO event_series (id, ${FIELDS.join(', ')}, updated_by_user_id) VALUES (?, ${FIELDS.map(() => '?').join(', ')}, ?)`,
    [id, ...FIELDS.map((f) => values[f]), user.id]);
  await tr.save(db, id, trValues, user.id);
  return id;
}

async function update(id, body, user) {
  const existing = await getOr404(id);
  const { values, errors, trValues } = readInput(body, existing);
  if (!errors.series_key && (await keyTaken(values.series_key, id))) errors.series_key = 'Diesen Schlüssel gibt es schon.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) values.sort_order = existing.sort_order;
  await db.query(`UPDATE event_series SET ${FIELDS.map((f) => `${f} = ?`).join(', ')}, updated_by_user_id = ? WHERE id = ?`,
    [...FIELDS.map((f) => values[f]), user.id, id]);
  await tr.save(db, id, trValues, user.id);
}

async function remove(id) {
  await getOr404(id);
  const n = (await usage())[id] || 0;
  if (n) throw new ValidationError({ delete: `Die Reihe hat noch ${n} Veranstaltung(en). Nehmen Sie sie dort heraus oder deaktivieren Sie die Reihe.` });
  await db.query('DELETE FROM event_series WHERE id = ?', [id]);
}

/* ---------- Erweiterung der Veranstaltungen ---------- */

function makeExtension(isEnabled) {
  return {
    name: 'series',
    isEnabled,
    formView: 'series/_event_form',
    publicView: 'series/_public',

    async form(entity, body) {
      const current = body ? text(body.series_id) : await seriesIdOf(entity && entity.id);
      const all = await list();
      const options = all.filter((s) => s.is_active || s.id === current)
        .map((s) => ({ value: s.id, label: s.name + (s.is_active ? '' : ' (deaktiviert)') }));
      const others = current && entity && entity.id
        ? (await eventsOf(current)).filter((e) => e.id !== entity.id) : [];
      return { current: current || '', options, others };
    },

    async read(body) {
      if (body.series_present !== '1') return { values: undefined, errors: {} };
      const id = text(body.series_id) || null;
      if (id && !(await find(id))) return { values: undefined, errors: { series_id: 'Diese Reihe gibt es nicht.' } };
      return { values: { id }, errors: {} };
    },

    async save(conn, eventId, values) {
      if (!values) return;
      await conn.query('DELETE FROM event_series_members WHERE event_id = ?', [eventId]);
      if (values.id) await conn.query('INSERT INTO event_series_members (event_id, series_id) VALUES (?, ?)', [eventId, values.id]);
    },

    async copy(conn, fromId, toId) {
      await conn.query('INSERT INTO event_series_members (event_id, series_id) SELECT ?, series_id FROM event_series_members WHERE event_id = ?', [toId, fromId]);
    },

    /**
     * { [eventId]: { id, key, name, events: [{ id, slug, title }] } } nur für Veranstaltungen in einer aktiven Reihe.
     * events: die anderen veröffentlichten Veranstaltungen der Reihe (Titel übersetzt).
     */
    async output(eventIds, { lang = i18n.MAIN } = {}) {
      if (!eventIds.length) return {};
      lang = i18n.pick(lang);
      const [mem] = await db.query(
        `SELECT m.event_id, s.id, s.series_key, s.name FROM event_series_members m JOIN event_series s ON s.id = m.series_id
         WHERE s.is_active = 1 AND m.event_id IN (?)`, [eventIds]);
      if (!mem.length) return {};
      const seriesIds = [...new Set(mem.map((r) => r.id))];
      const [peers] = await db.query(
        `SELECT m.series_id, e.id, e.slug, e.title FROM event_series_members m JOIN events e ON e.id = m.event_id
         WHERE e.status = 'published' AND m.series_id IN (?) ORDER BY e.title`, [seriesIds]);
      const names = await tr.forLang(seriesIds, lang);
      const titles = lang === i18n.MAIN ? {} : await require('../events/events.service').tr.forLang([...new Set(peers.map((p) => p.id))], lang);
      const out = {};
      for (const r of mem) {
        out[r.event_id] = {
          id: r.id,
          key: r.series_key,
          name: (names[r.id] && names[r.id].name) || r.name,
          events: peers.filter((p) => p.series_id === r.id && p.id !== r.event_id)
            .map((p) => ({ id: p.id, slug: p.slug, title: (titles[p.id] && titles[p.id].title) || p.title })),
        };
      }
      return out;
    },

    /** ?series=a,b → Veranstaltungen dieser Reihen */
    async filter(query) {
      const q = text(Array.isArray(query.series) ? query.series.join(',') : query.series);
      if (!q) return null;
      const keys = [...new Set(q.toLowerCase().split(',').map((s) => s.trim()).filter(Boolean))].slice(0, 50);
      if (!keys.length) return null;
      const [rows] = await db.query(
        `SELECT m.event_id FROM event_series_members m JOIN event_series s ON s.id = m.series_id
         WHERE s.is_active = 1 AND s.series_key IN (?)`, [keys]);
      return rows.map((r) => r.event_id);
    },
  };
}

module.exports = { tr, list, find, usage, eventsOf, toForm, getOr404, create, update, remove, makeExtension };
