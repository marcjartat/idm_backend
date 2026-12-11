const crypto = require('crypto');
const repo = require('./categories.repository');
const color = require('../../lib/color');
const { text, int, slugify, lengthErrors, SLUG_RE } = require('../../lib/input');
const { HttpError, ValidationError } = require('../../lib/errors');
const db = require('../../db/pool');
const i18n = require('../../lib/i18n');

const tr = require('../../lib/translations').create({
  table: 'category_translations', idColumn: 'category_id', fields: { label: { max: 100 } },
});

/* ---------- Kategorien ---------- */

function readInput(body, existing) {
  const errors = {};
  const v = {};
  v.label = text(body.label);
  if (!v.label) errors.label = 'Bitte eine Bezeichnung angeben.';

  v.slug = (text(body.slug) || slugify(v.label || '')).toLowerCase();
  if (!v.slug || !SLUG_RE.test(v.slug)) errors.slug = 'Nur Kleinbuchstaben, Ziffern und einzelne Bindestriche.';
  Object.assign(errors, lengthErrors(v, { label: 100, slug: 100 }));

  const b = color.readBadge(body);
  v.badge_bg = b.values.bg;
  v.badge_fg = b.values.fg;
  Object.assign(errors, b.errors);

  const sort = int(body.sort_order, { min: 0, max: 100000 });
  if (sort.error) errors.sort_order = sort.error;
  v.sort_order = sort.value;
  v.is_active = existing ? (body.is_active === '1' ? 1 : 0) : 1;
  const t = tr.read(body);
  Object.assign(errors, t.errors);
  return { values: v, errors, trValues: t.values };
}

function toForm(c) {
  return {
    label: c.label, slug: c.slug, sort_order: String(c.sort_order), is_active: c.is_active ? '1' : '',
    ...color.badgeToForm(c.badge_bg, c.badge_fg),
  };
}

async function getOr404(target, id) {
  const c = await repo.find(target, id);
  if (!c) throw new HttpError(404, 'Kategorie nicht gefunden');
  return c;
}

async function create(target, body, user) {
  const { values, errors, trValues } = readInput(body, null);
  if (!errors.slug && (await repo.slugExists(target, values.slug))) errors.slug = 'Dieses Kürzel gibt es schon.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) values.sort_order = await repo.nextSortOrder(target);
  const id = crypto.randomUUID();
  await repo.insert(target, id, values, user.id);
  await tr.save(db, id, trValues, user.id);
  return id;
}

async function update(target, id, body, user) {
  const existing = await getOr404(target, id);
  const { values, errors, trValues } = readInput(body, existing);
  if (!errors.slug && (await repo.slugExists(target, values.slug, id))) errors.slug = 'Dieses Kürzel gibt es schon.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) values.sort_order = existing.sort_order;
  await repo.update(target, id, values, user.id);
  await tr.save(db, id, trValues, user.id);
}

/** Löschen nur, solange die Kategorie nirgends zugeordnet ist. Sonst deaktivieren. */
async function remove(target, id) {
  const c = await getOr404(target, id);
  if (c.usage_count)
    throw new ValidationError({ delete: `Die Kategorie ist ${c.usage_count} ${c.usage_count === 1 ? target.singular : target.label} zugeordnet. Deaktivieren Sie sie stattdessen.` });
  await repo.remove(target, id);
}

/* ---------- Erweiterung der Zielentität ---------- */

const asList = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]).map(String);
/** Kategorie für Ausgabe und API; trRow: Übersetzung in der gewünschten Sprache (oder leer) */
const forOutput = (c, trRow) => ({ key: c.slug, label: tr.apply(c, trRow).values.label, badge: color.badgeApi(color.badge(c.badge_bg, c.badge_fg)) });

/** Kategorien in einer Sprache für Ausgabe und API */
async function localized(list, lang) {
  const t = await tr.forLang([...new Set(list.map((c) => c.id))], i18n.pick(lang));
  return list.map((c) => ({ c, out: forOutput(c, t[c.id]) }));
}

/**
 * Erweiterung für eine Zielentität (z. B. Veranstaltungen), Vertrag siehe src/lib/extensions.js.
 * Formular: Checkboxen „categories“ plus Marker „categories_present“. Fehlt der Marker
 * (Formular ohne Kategorien), bleiben die Zuordnungen beim Speichern unverändert.
 */
function makeExtension(target, isEnabled) {
  return {
    name: 'categories',
    isEnabled,
    formView: 'categories/_entity_form',
    publicView: 'categories/_public',

    async form(entity, body) {
      const assigned = body ? asList(body.categories) : entity ? await repo.assignedIds(target, entity.id) : [];
      const items = (await repo.list(target))
        .filter((c) => c.is_active || assigned.includes(c.id))
        .map((c) => ({ id: c.id, label: c.label, is_active: !!c.is_active, badge: color.badge(c.badge_bg, c.badge_fg), checked: assigned.includes(c.id) }));
      return { target, items };
    },

    async read(body, { entity }) {
      if (body.categories_present !== '1') return { values: null, errors: {} };
      const ids = [...new Set(asList(body.categories))];
      const all = await repo.list(target);
      const current = entity ? await repo.assignedIds(target, entity.id) : [];
      // Deaktivierte Kategorien dürfen bleiben, aber nicht neu zugeordnet werden
      const ok = ids.filter((id) => all.some((c) => c.id === id && (c.is_active || current.includes(id))));
      const errors = ok.length === ids.length ? {} : { categories: 'Diese Kategorie gibt es nicht oder sie ist deaktiviert.' };
      return { values: ok, errors };
    },

    async save(conn, entityId, values) {
      if (values == null) return;
      await repo.setAssigned(conn, target, entityId, values);
    },

    async copy(conn, fromId, toId) {
      await conn.query(
        `INSERT INTO \`${target.table}\` (\`${target.fk}\`, category_id) SELECT ?, category_id FROM \`${target.table}\` WHERE \`${target.fk}\` = ?`,
        [toId, fromId]);
    },

    /** Nur aktive Kategorien; jeder Eintrag bekommt eine Liste, auch wenn sie leer ist. */
    async output(entityIds, opts = {}) {
      const out = Object.fromEntries(entityIds.map((id) => [id, []]));
      for (const { c, out: o } of await localized(await repo.activeFor(target, entityIds), opts.lang)) out[c.entity_id].push(o);
      return out;
    },

    /** ?category=a,b → Einträge mit mindestens einer dieser Kategorien */
    async filter(query) {
      const q = text(Array.isArray(query.category) ? query.category.join(',') : query.category);
      if (!q) return null;
      const slugs = [...new Set(q.toLowerCase().split(',').map((s) => s.trim()).filter(Boolean))].slice(0, 50);
      return repo.entityIdsWithAny(target, slugs);
    },

    /** Badges für Listen (Verwaltung, öffentliche Übersicht) */
    badges(data) {
      return (data || []).map((c) => ({ text: c.label, b: c.badge }));
    },
  };
}

module.exports = { tr, localized, readInput, toForm, getOr404, create, update, remove, makeExtension };
