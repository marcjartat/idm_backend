const crypto = require('crypto');
const config = require('../../config');
const db = require('../../db/pool');
const { withTransaction } = require('../../db/pool');
const repo = require('./locations.repository');
const extensions = require('./extensions');
const { text, int, decimal, toKey, lengthErrors, KEY_RE } = require('../../lib/input');
const dimensions = require('./dimensions');
const { richText, toPlainText } = require('../../lib/richtext');
const { HttpError, ValidationError } = require('../../lib/errors');
const color = require('../../lib/color');
const countries = require('../../lib/countries');
const i18n = require('../../lib/i18n');

const tr = require('../../lib/translations').create({
  table: 'location_translations', idColumn: 'location_id',
  fields: { name: { max: 255 }, directions: { richtext: true } },
});

/* ---------- Verweise anderer Module (z. B. Termine) ---------- */

// Wie beim Dateimodul: Module melden, welche Spalten auf locations.id zeigen.
// Ein Ort lässt sich nur löschen, solange ihn niemand verwendet.
const references = [];
/** Ist der Ort selbst oder einer seiner Unterorte in ids (Set)? */
const holdsAny = (node, ids) => ids.has(node.id) || [...descendantIds(node)].some((id) => ids.has(id));

function registerReference(table, column, label) {
  references.push({ table, column, label });
}

async function usage(id) {
  const out = [];
  for (const r of references) {
    const [rows] = await db.query(`SELECT COUNT(*) AS n FROM \`${r.table}\` WHERE \`${r.column}\` = ?`, [id]);
    if (Number(rows[0].n)) out.push(`${rows[0].n} ${r.label}`);
  }
  return out;
}

/* ---------- Baum und Vererbung ---------- */

const ADDRESS = ['street', 'postal_code', 'city', 'country_code'];
const hasAddress = (n) => ADDRESS.some((f) => n[f] != null);

/** Wirksamer Wert: eigener, vom nächsthöheren Ort geerbter oder Vorgabe der Instanz. */
function effectiveOf(n, ancestors) {
  const chain = [n, ...ancestors.slice().reverse()]; // erst der Ort selbst, dann aufwärts
  const pick = (has, value) => {
    const hit = chain.find(has);
    if (!hit) return null;
    return hit.id === n.id
      ? { value: value(hit), source: 'own', from: null }
      : { value: value(hit), source: 'inherited', from: { id: hit.id, name: hit.name } };
  };
  const address = pick(hasAddress, (x) => Object.fromEntries(ADDRESS.map((f) => [f, x[f]])))
    || { value: null, source: null, from: null };
  const timezone = pick((x) => x.timezone, (x) => x.timezone)
    || { value: config.timezone, source: 'instance', from: null };
  const directions = pick((x) => x.directions, (x) => x.directions) || { value: null, source: null, from: null };
  // Farbe als Paar: Hintergrund und Textfarbe kommen immer vom selben Ort
  const badge = pick((x) => x.badge_bg, (x) => color.badge(x.badge_bg, x.badge_fg)) || { value: null, source: null, from: null };
  return { address, timezone, directions, badge };
}

/**
 * Lädt alle Orte als Baum: { byId, roots, flat } mit path, depth, ancestors und effective je Ort.
 * lang (außer Deutsch): Name und Anfahrt übersetzt, sofern vorhanden; je Ort steht in fallback,
 * was auf Deutsch bleibt. Für die Verwaltung immer ohne lang.
 */
async function loadTree(lang = i18n.MAIN) {
  lang = i18n.pick(lang);
  let [rows, estimates] = await Promise.all([repo.listAll(), dimensions.estimates()]); // eslint-disable-line prefer-const
  if (lang !== i18n.MAIN) {
    const t = await tr.forLang(rows.map((r) => r.id), lang);
    rows = rows.map((r) => {
      const a = tr.apply(r, t[r.id]);
      return { ...r, ...a.values, fallback: a.fallback };
    });
  }
  rows = rows.map((r) => ({ ...r, lang }));
  const byId = new Map(rows.map((r) => [r.id, { ...r, children: [] }]));
  const roots = [];
  for (const n of byId.values()) {
    const parent = n.parent_id ? byId.get(n.parent_id) : null;
    if (parent) parent.children.push(n);
    else roots.push(n);
  }
  const flat = [];
  const visit = (n, ancestors) => {
    n.ancestors = ancestors;
    n.depth = ancestors.length;
    n.path = [...ancestors.map((a) => a.name), n.name];
    n.effective = effectiveOf(n, ancestors);
    n.measured = estimates.get(n.id) || null; // aus dem Raumplan berechnet
    n.dimensions = n.is_online ? null : dimensions.of(n, n.measured);
    n.size = dimensions.text(n.dimensions, lang); // 'ca. 677 m² (38,1 × 17,8 m)' oder ''
    flat.push(n);
    for (const c of n.children) visit(c, [...ancestors, n]);
  };
  roots.forEach((r) => visit(r, []));
  return { byId, roots, flat };
}

function descendantIds(node) {
  const ids = new Set();
  const walk = (n) => n.children.forEach((c) => { ids.add(c.id); walk(c); });
  walk(node);
  return ids;
}

async function getOr404(id) {
  const tree = await loadTree();
  const node = tree.byId.get(id);
  if (!node) throw new HttpError(404, 'Ort nicht gefunden');
  return { node, tree };
}

/* ---------- Eingaben ---------- */

function isValidTimezone(tz) {
  try {
    new Intl.DateTimeFormat('de-AT', { timeZone: tz });
    return true;
  } catch (err) {
    return false;
  }
}

function isHttpUrl(s) {
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch (err) {
    return false;
  }
}

/** existing: { node, tree } beim Bearbeiten, sonst { tree } */
async function readInput(body, { node = null, tree }) {
  const errors = {};
  const v = {};
  const types = await repo.listTypes();

  v.name = text(body.name);
  if (!v.name) errors.name = 'Bitte einen Namen angeben.';

  v.type_id = text(body.type_id);
  const type = types.find((t) => t.id === v.type_id && (t.is_active || (node && node.type_id === t.id)));
  if (!type) errors.type_id = 'Bitte eine Ortsart wählen.';

  // Übergeordneter Ort: muss existieren, darf nicht der Ort selbst oder darunter liegen
  v.parent_id = text(body.parent_id);
  const parent = v.parent_id ? tree.byId.get(v.parent_id) : null;
  if (v.parent_id && !parent) errors.parent_id = 'Diesen Ort gibt es nicht.';
  else if (parent && node && (parent.id === node.id || descendantIds(node).has(parent.id)))
    errors.parent_id = 'Ein Ort kann nicht unter sich selbst oder einem seiner Unterorte liegen.';
  else if (parent && !parent.is_active && (!node || node.parent_id !== parent.id))
    errors.parent_id = 'Dieser Ort ist deaktiviert.';
  else if (parent && parent.is_online)
    errors.parent_id = 'Online-Orte können keine Unterorte haben.';
  if (type && type.is_online && node && node.children.length && !errors.type_id)
    errors.type_id = 'Ein Ort mit Unterorten kann nicht online sein.';
  if (type && type.requires_parent && !parent && !errors.parent_id)
    errors.parent_id = `Ein Ort der Art „${type.label}“ braucht einen übergeordneten Ort.`;

  const online = type ? !!type.is_online : false;
  for (const f of ADDRESS) v[f] = online ? null : text(body[f]);
  if (v.country_code) v.country_code = v.country_code.toUpperCase();
  if (v.country_code && !countries.isCountry(v.country_code)) errors.country_code = 'Bitte ein Land aus der Liste wählen.';
  v.online_url = online ? text(body.online_url) : null;
  if (v.online_url && !isHttpUrl(v.online_url)) errors.online_url = 'Bitte eine vollständige Adresse mit https:// angeben.';

  v.timezone = text(body.timezone);
  if (v.timezone && !isValidTimezone(v.timezone)) errors.timezone = 'Unbekannte Zeitzone. Beispiel: Europe/Vienna';

  v.directions = richText(body.directions);
  if (v.directions && Buffer.byteLength(v.directions) > 65535) errors.directions = 'Der Text ist zu lang.';

  const cap = int(body.capacity, { min: 1, max: 1000000 });
  if (cap.error) errors.capacity = cap.error;
  v.capacity = cap.value;

  for (const [f, max] of [['area_sqm', 1000000], ['length_m', 10000], ['width_m', 10000], ['height_m', 1000]]) {
    const d = online ? { value: null } : decimal(body[f], { max });
    if (d.error) errors[f] = d.error;
    v[f] = d.value;
  }
  if (!v.length_m !== !v.width_m && !errors.length_m && !errors.width_m) errors[v.length_m ? 'width_m' : 'length_m'] = 'Bitte Länge und Breite gemeinsam angeben.';

  const b = color.readBadge(body);
  v.badge_bg = b.values.bg;
  v.badge_fg = b.values.fg;
  Object.assign(errors, b.errors);

  Object.assign(errors, lengthErrors(v, { name: 255, street: 255, postal_code: 20, city: 120, online_url: 500 }));

  // Aktiv/inaktiv nur beim Bearbeiten; neue Orte sind aktiv
  v.is_active = node ? (body.is_active === '1' ? 1 : 0) : 1;
  if (node && !v.is_active && node.children.some((c) => c.is_active))
    errors.is_active = 'Zuerst die Unterorte deaktivieren.';
  if (v.is_active && parent && !parent.is_active && !errors.parent_id)
    errors.is_active = 'Der übergeordnete Ort ist deaktiviert.';

  const t = tr.read(body);
  Object.assign(errors, t.errors);
  return { values: v, errors, trValues: t.values };
}

function toForm(n) {
  const s = (x) => (x == null ? '' : String(x));
  return {
    name: n.name, type_id: n.type_id, parent_id: s(n.parent_id),
    street: s(n.street), postal_code: s(n.postal_code), city: s(n.city), country_code: s(n.country_code),
    timezone: s(n.timezone), directions: s(n.directions), capacity: s(n.capacity),
    ...Object.fromEntries(['area_sqm', 'length_m', 'width_m', 'height_m'].map((k) => [k, n[k] == null ? '' : String(Number(n[k])).replace('.', ',')])),
    online_url: s(n.online_url), is_active: n.is_active ? '1' : '',
    ...color.badgeToForm(n.badge_bg, n.badge_fg),
  };
}

async function readAll(body, ctx) {
  const core = await readInput(body, ctx);
  const ext = await extensions.read(body, { entity: ctx.node || null });
  return { values: core.values, trValues: core.trValues, extValues: ext.values, errors: { ...core.errors, ...ext.errors } };
}

async function create(body, user) {
  const tree = await loadTree();
  const { values, trValues, extValues, errors } = await readAll(body, { tree });
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const id = crypto.randomUUID();
  await withTransaction(async (conn) => {
    await repo.insert(conn, id, values, user.id);
    await tr.save(conn, id, trValues, user.id);
    await extensions.save(conn, id, extValues);
  });
  return id;
}

async function update(id, body, user) {
  const { node, tree } = await getOr404(id);
  const { values, trValues, extValues, errors } = await readAll(body, { node, tree });
  if (Object.keys(errors).length) throw new ValidationError(errors);
  await withTransaction(async (conn) => {
    await repo.update(conn, id, values, user.id);
    await tr.save(conn, id, trValues, user.id);
    await extensions.save(conn, id, extValues);
  });
}

/**
 * Verschiebt Orte samt ihren Unterorten unter einen anderen Ort (parentId leer = oberste Ebene), alle oder keinen.
 * Ist mit einem Ort auch einer seiner Unterorte gewählt, bleibt der, wo er ist: Er wandert ohnehin mit.
 * → { moved: [ids], from: gemeinsamer bisheriger Ort (null = oberste Ebene, undefined = verschiedene) }
 */
async function move(ids, parentId, user) {
  const fail = (message) => { throw new ValidationError({ move: message }); };
  const tree = await loadTree();
  const chosen = new Set(ids);
  if (!chosen.size) fail('Bitte zuerst Orte anhaken.');
  const nodes = [...chosen].map((id) => tree.byId.get(id) || fail('Einen der Orte gibt es nicht mehr.'))
    .filter((n) => !n.ancestors.some((a) => chosen.has(a.id)));
  const parent = parentId ? tree.byId.get(parentId) : null;
  if (parentId && !parent) fail('Den Zielort gibt es nicht mehr.');
  if (parent && parent.is_online) fail('Online-Orte können keine Unterorte haben.');
  if (parent && !parent.is_active) fail(`„${parent.name}“ ist deaktiviert.`);
  const moving = nodes.filter((n) => (n.parent_id || null) !== (parent ? parent.id : null));
  for (const n of moving) {
    if (parent && (parent.id === n.id || parent.ancestors.some((a) => a.id === n.id))) fail(`„${n.name}“ kann nicht unter sich selbst oder einem seiner Unterorte liegen.`);
    if (!parent && n.requires_parent) fail(`„${n.name}“ (${n.type_label}) braucht einen übergeordneten Ort.`);
  }
  await withTransaction(async (conn) => {
    for (const n of moving) await repo.setParent(conn, n.id, parent ? parent.id : null, user.id);
  });
  const from = new Set(moving.map((n) => n.parent_id || null));
  return { moved: moving.map((n) => n.id), from: from.size === 1 ? [...from][0] : undefined };
}

async function remove(id) {
  const { node } = await getOr404(id);
  if (node.children.length) throw new ValidationError({ delete: 'Der Ort hat Unterorte. Bitte diese zuerst verschieben oder löschen.' });
  const used = await usage(id);
  if (used.length) throw new ValidationError({ delete: `Der Ort wird verwendet (${used.join(', ')}). Deaktivieren Sie ihn stattdessen.` });
  await repo.remove(id);
}

/* ---------- Ortsarten ---------- */

function readTypeInput(body, existing) {
  const errors = {};
  const v = {};
  v.label = text(body.label);
  if (!v.label) errors.label = 'Bitte eine Bezeichnung angeben.';
  Object.assign(errors, lengthErrors(v, { label: 100 }));
  if (!existing) {
    v.type_key = text(body.type_key) || toKey(v.label);
    if (!KEY_RE.test(v.type_key || '')) errors.type_key = 'Kleinbuchstaben, Ziffern und Unterstriche, beginnend mit einem Buchstaben.';
  }
  v.requires_parent = body.requires_parent === '1' ? 1 : 0;
  v.is_online = body.is_online === '1' ? 1 : 0;
  v.is_active = existing ? (body.is_active === '1' ? 1 : 0) : 1;
  const sort = int(body.sort_order, { min: 0, max: 100000 });
  if (sort.error) errors.sort_order = sort.error;
  v.sort_order = sort.value;
  return { values: v, errors };
}

function typeToForm(t) {
  return {
    label: t.label, type_key: t.type_key, requires_parent: t.requires_parent ? '1' : '',
    is_online: t.is_online ? '1' : '', is_active: t.is_active ? '1' : '', sort_order: String(t.sort_order),
  };
}

async function getTypeOr404(id) {
  const t = await repo.findType(id);
  if (!t) throw new HttpError(404, 'Ortsart nicht gefunden');
  return t;
}

async function createType(body) {
  const { values, errors } = readTypeInput(body, null);
  if (!errors.type_key && (await repo.typeKeyExists(values.type_key))) errors.type_key = 'Diesen Schlüssel gibt es schon.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) values.sort_order = await repo.nextTypeSortOrder();
  const id = crypto.randomUUID();
  await repo.insertType(id, values);
  return id;
}

async function updateType(id, body) {
  const existing = await getTypeOr404(id);
  const { values, errors } = readTypeInput(body, existing);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) values.sort_order = existing.sort_order;
  await repo.updateType(id, values);
}

async function deleteType(id) {
  const t = await getTypeOr404(id);
  if (t.location_count) throw new ValidationError({ delete: `Es gibt ${t.location_count} Ort(e) dieser Art. Deaktivieren Sie sie stattdessen.` });
  await repo.deleteType(id);
}

/* ---------- Ausgabe ---------- */

/** Pfad als Text, z. B. „iDM Matrei · Schulungszentrum · 2. OG · Raum 2.04“ */
const pathText = (n) => n.path.join(' · ');

/** Ort für die API. online_url bleibt intern (geht später nur an Angemeldete). */
/** Anschrift für die API: Land als ISO-Code und als Name in der Sprache des Baums */
function addressApi(a, lang) {
  if (!a) return null;
  const { country_code: code, ...rest } = a;
  return { ...rest, country_code: code || null, country: code ? countries.nameOf(code, lang) : null };
}

/** Oberster Ort im Baum (Standort): Name, Stadt und Land für Listen und Filter */
function rootOf(n) {
  return n.ancestors && n.ancestors.length ? n.ancestors[0] : n;
}

function siteApi(n) {
  const r = rootOf(n);
  const a = r.effective.address.value || {};
  const code = a.country_code || null;
  return {
    id: r.id,
    name: r.name,
    city: a.city || null,
    country_code: code,
    country: code ? countries.nameOf(code, r.lang) : null,
    is_online: !!r.is_online,
    badge: color.badgeApi(r.effective.badge.value),
  };
}

/** Ids aller Orte, deren oberster Ort in einer dieser Städte liegt (Vergleich ohne Groß-/Kleinschreibung) */
function idsInCities(tree, cities) {
  const want = new Set(cities.map((c) => String(c).trim().toLowerCase()).filter(Boolean));
  const ids = [];
  for (const r of tree.roots) {
    const a = r.effective.address.value;
    if (a && a.city && want.has(a.city.trim().toLowerCase())) ids.push(r.id, ...descendantIds(r));
  }
  return ids;
}

function toApi(n, ext = {}) {
  const e = n.effective;
  return {
    id: n.id,
    lang: n.lang || i18n.MAIN,
    fallback: n.fallback || [],
    type: { key: n.type_key, label: n.type_label },
    name: n.name,
    parent_id: n.parent_id,
    path: n.path,
    path_text: pathText(n),
    is_online: !!n.is_online,
    address: addressApi(e.address.value, n.lang),
    address_from: e.address.from,
    timezone: e.timezone.value,
    directions: e.directions.value, // HTML (bereinigt)
    directions_text: toPlainText(e.directions.value),
    capacity: n.capacity,
    badge: color.badgeApi(e.badge.value), // { bg, fg } oder null, ggf. geerbt
    badge_from: e.badge.from,
    ...ext,
  };
}

module.exports = {
  tr, addressApi, extensions, registerReference, loadTree, getOr404, descendantIds, holdsAny, rootOf, siteApi, idsInCities, readInput, toForm,
  create, update, move, remove, usage, pathText, toApi,
  readTypeInput, typeToForm, getTypeOr404, createType, updateType, deleteType,
};
