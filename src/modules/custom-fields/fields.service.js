const crypto = require('crypto');
const repo = require('./fields.repository');
const { text, int, toKey, KEY_RE } = require('../../lib/input');
const { richText, toPlainText } = require('../../lib/richtext');
const { HttpError, ValidationError } = require('../../lib/errors');
const db = require('../../db/pool');
const i18n = require('../../lib/i18n');

/**
 * Übersetzungen der Felddefinition. options: { "deutscher Auswahlwert": "Übersetzung" }; im Formular
 * eine Zeile je deutschem Wert in derselben Reihenfolge. Gespeichert wird bei Einträgen immer der deutsche Wert.
 */
const germanOptions = (body) => String(body.options || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
const tr = require('../../lib/translations').create({
  table: 'field_definition_translations', idColumn: 'field_id',
  fields: {
    label: { max: 255 },
    help_text: { max: 500 },
    options: {
      json: true,
      parse(raw, body) {
        const de = [...new Set(germanOptions(body))];
        const lines = String(raw || '').split(/\r?\n/).map((x) => x.trim());
        const out = {};
        de.forEach((o, i) => { if (lines[i]) out[o] = lines[i].slice(0, 255); });
        return Object.keys(out).length ? out : null;
      },
    },
  },
});

/** Felddefinitionen in einer Sprache: label, help_text und optionLabels (deutscher Wert → Anzeige) */
async function localizeDefs(defs, lang) {
  lang = i18n.pick(lang);
  const t = await tr.forLang(defs.map((d) => d.id), lang);
  return defs.map((d) => {
    const row = t[d.id] || {};
    const a = tr.apply({ label: d.label, help_text: d.help_text }, { label: row.label, help_text: row.help_text });
    return { ...d, ...a.values, lang, optionLabels: row.options || {} };
  });
}

const TRANSLATABLE = ['text', 'richtext']; // Werte dieser Typen lassen sich je Sprache übersetzen
const TR_SEP = '__'; // Formularfeld einer Übersetzung: xf_<field_key>__<sprache>

const TYPES = {
  richtext: 'Text mit Formatierung',
  text: 'Kurzer Text',
  number: 'Zahl',
  boolean: 'Ja/Nein',
  select: 'Auswahl',
};
const PREFIX = 'xf_'; // Formularfelder der Inhaltsfelder: xf_<field_key>


/* ---------- Felddefinitionen ---------- */

function readDefinitionInput(target, body, existing) {
  const errors = {};
  const v = {};
  v.label = text(body.label);
  if (!v.label) errors.label = 'Bitte eine Bezeichnung angeben.';
  else if (v.label.length > 255) errors.label = 'Höchstens 255 Zeichen.';

  // Schlüssel und Typ stehen nach dem Anlegen fest
  if (existing) {
    v.field_key = existing.field_key;
    v.type = existing.type;
  } else {
    v.field_key = text(body.field_key) || toKey(v.label);
    if (!KEY_RE.test(v.field_key || ''))
      errors.field_key = 'Kleinbuchstaben, Ziffern und Unterstriche, beginnend mit einem Buchstaben.';
    v.type = text(body.type);
    if (!TYPES[v.type]) errors.type = 'Bitte einen Typ wählen.';
  }

  v.help_text = text(body.help_text);
  if (v.help_text && v.help_text.length > 500) errors.help_text = 'Höchstens 500 Zeichen.';

  if (v.type === 'select') {
    const opts = String(body.options || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    v.options = [...new Set(opts)];
    if (!v.options.length) errors.options = 'Bitte mindestens einen Auswahlwert angeben (einer pro Zeile).';
  } else {
    v.options = null;
  }

  v.is_required = body.is_required === '1' && v.type !== 'boolean' ? 1 : 0;
  v.is_public = body.is_public === '1' ? 1 : 0;
  v.child_override = target.children && body.child_override === '1' ? 1 : 0;
  v.is_active = existing ? (body.is_active === '1' ? 1 : 0) : 1;

  const sort = int(body.sort_order, { min: 0, max: 100000 });
  if (sort.error) errors.sort_order = sort.error;
  v.sort_order = sort.value;
  const t = tr.read(v.type === 'select' ? body : { ...body, options: '' });
  Object.assign(errors, t.errors);
  return { values: v, errors, trValues: t.values };
}

function definitionToForm(d) {
  return {
    label: d.label,
    field_key: d.field_key,
    type: d.type,
    help_text: d.help_text || '',
    options: (d.options || []).join('\n'),
    is_required: d.is_required ? '1' : '',
    is_public: d.is_public ? '1' : '',
    child_override: d.child_override ? '1' : '',
    is_active: d.is_active ? '1' : '',
    sort_order: String(d.sort_order),
  };
}

async function getDefinitionOr404(target, id) {
  const d = await repo.findDefinition(target, id);
  if (!d) throw new HttpError(404, 'Feld nicht gefunden');
  return d;
}

async function createDefinition(target, body, user) {
  const { values, errors, trValues } = readDefinitionInput(target, body, null);
  if (!errors.field_key && (await repo.keyExists(target, values.field_key)))
    errors.field_key = 'Diesen Schlüssel gibt es schon.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) values.sort_order = await repo.nextSortOrder(target);
  const id = crypto.randomUUID();
  await repo.insertDefinition(target, id, values, user.id);
  await tr.save(db, id, trValues, user.id);
  return id;
}

async function updateDefinition(target, id, body, user) {
  const existing = await getDefinitionOr404(target, id);
  const { values, errors, trValues } = readDefinitionInput(target, body, existing);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) values.sort_order = existing.sort_order;
  await repo.updateDefinition(target, id, values, user.id);
  await tr.save(db, id, trValues, user.id);
}

/** Löschen nur, solange kein Eintrag einen Wert hat. Sonst deaktivieren. */
async function deleteDefinition(target, id) {
  const d = await getDefinitionOr404(target, id);
  if (d.value_count > 0)
    throw new ValidationError({ delete: `Das Feld ist bei ${d.value_count} Einträgen (${target.label}) ausgefüllt. Deaktivieren Sie es stattdessen.` });
  await repo.deleteDefinition(target, id);
}

/* ---------- Werte ---------- */

/** Rohwert aus dem Formular → gespeicherter Wert (String) oder null. */
function parseValue(def, raw, current) {
  switch (def.type) {
    case 'richtext':
      return { value: richText(raw) };
    case 'text': {
      const s = text(raw);
      if (s && s.length > 1000) return { error: 'Höchstens 1000 Zeichen.' };
      return { value: s };
    }
    case 'number': {
      const s = text(raw);
      if (s == null) return { value: null };
      if (!/^-?\d{1,12}([.,]\d{1,6})?$/.test(s)) return { error: 'Bitte eine Zahl eingeben, z. B. 12 oder 7,5.' };
      return { value: String(Number(s.replace(',', '.'))) };
    }
    case 'boolean':
      // Nur „Ja“ wird gespeichert; kein Eintrag bedeutet „Nein“
      return { value: raw === '1' ? '1' : null };
    case 'select': {
      const s = text(raw);
      // Ein nicht mehr angebotener Wert darf bleiben, wenn er schon gespeichert war
      if (s != null && !(def.options || []).includes(s) && s !== current) return { error: 'Bitte einen Wert aus der Liste wählen.' };
      return { value: s };
    }
    default:
      return { value: null };
  }
}

/** Gespeicherter Wert → Wert für die API (typisiert). */
/**
 * Formularwert eines Felds. Ja/Nein-Felder schicken ein verstecktes „0“ vor der Checkbox mit,
 * damit „nicht angehakt“ von „nicht im Formular“ unterscheidbar ist; angehakt kommen beide Werte.
 */
function formValue(raw) {
  return Array.isArray(raw) ? raw[raw.length - 1] : raw;
}

function apiValue(def, value) {
  if (def.type === 'number') return Number(value);
  if (def.type === 'boolean') return value === '1';
  return value;
}

/** Gespeicherter Wert → Anzeige (bei richtext HTML, sonst Text). */
function displayValue(def, value) {
  const lang = def.lang || i18n.MAIN;
  if (def.type === 'number') return Number(value).toLocaleString(lang === 'de' ? 'de-AT' : lang);
  if (def.type === 'boolean') return i18n.t(lang, value === '1' ? 'fields.yes' : 'fields.no');
  if (def.type === 'select') return (def.optionLabels && def.optionLabels[value]) || value;
  return value;
}

/**
 * Ein Feld mit Wert für Ausgabe und API. translated: übersetzter Wert (Text) oder undefined.
 * fallback: true, wenn ein übersetzbarer Wert mangels Übersetzung auf Deutsch kommt.
 */
function outputItem(d, value, translated) {
  const lang = d.lang || i18n.MAIN;
  const tr = TRANSLATABLE.includes(d.type) && lang !== i18n.MAIN;
  if (tr && translated != null) value = translated;
  return {
    key: d.field_key,
    label: d.label,
    type: d.type,
    value: apiValue(d, value),
    ...(tr ? { fallback: translated == null } : {}),
    // richtext: value ist HTML, text der reine Text; sonst display = formatierte Anzeige
    ...(d.type === 'richtext' ? { text: toPlainText(value) } : { display: displayValue(d, value) }),
  };
}

async function valueMap(target, entityIds) {
  const map = {};
  for (const r of await repo.valuesFor(target, entityIds)) (map[r.entity_id] ||= {})[r.field_id] = r.value;
  return map;
}

/** Übersetzte Werte: { [entityId]: { [fieldId]: { [lang]: Wert } } }, optional nur eine Sprache */
async function translatedMap(type, entityIds, lang = null) {
  const map = {};
  for (const r of await repo.translatedValues(type, entityIds, lang)) ((map[r.entity_id] ||= {})[r.field_id] ||= {})[r.lang] = r.value;
  return map;
}

/** Übersetzungen der Werte aus dem Formular (nur Felder, die im Formular stehen) */
function readTranslations(d, body) {
  const out = {};
  if (!TRANSLATABLE.includes(d.type)) return { values: null, errors: {} };
  const errors = {};
  let seen = false;
  for (const lang of i18n.others()) {
    const name = PREFIX + d.field_key + TR_SEP + lang;
    if (!Object.prototype.hasOwnProperty.call(body, name)) continue;
    seen = true;
    const r = parseValue(d, formValue(body[name]));
    if (r.error) errors[name] = r.error;
    else out[lang] = r.value;
  }
  return { values: seen ? out : null, errors };
}

/* ---------- Erweiterung für ein Ziel (z. B. Veranstaltungen) ---------- */

/**
 * Baut die Erweiterung, die sich über target.extend() in die Zielentität einklinkt.
 * Der Eintrag (entity) braucht eine id; hat er status = 'published', dürfen Pflichtfelder nicht leer werden.
 */
function makeExtension(target, isEnabled) {
  const defs = (opts) => repo.listDefinitions(target, { activeOnly: true, ...opts });
  const stored = async (entity) => (entity ? (await valueMap(target, [entity.id]))[entity.id] || {} : {});

  return {
    name: 'fields',
    formView: 'custom-fields/_entity_form',
    publicView: 'custom-fields/_public',
    isEnabled,

    async form(entity, body) {
      const values = await stored(entity);
      const trs = entity && entity.id ? (await translatedMap(target.type, [entity.id]))[entity.id] || {} : {};
      const items = (await defs()).map((d) => {
        const name = PREFIX + d.field_key;
        let value;
        if (body) value = formValue(body[name]);
        else value = values[d.id];
        // Übersetzungen nur bei Text-Feldern: [{ lang, name, value }]
        const translations = TRANSLATABLE.includes(d.type) && d.is_public // interne Felder brauchen keine Übersetzung
          ? i18n.others().map((lang) => {
            const n = name + TR_SEP + lang;
            const v = body ? formValue(body[n]) : (trs[d.id] || {})[lang];
            return { lang, name: n, value: v == null ? '' : v };
          })
          : null;
        return { def: d, name, value: value == null ? '' : value, translations };
      });
      return { target: { type: target.type, label: target.label, children: target.children || null }, items };
    },

    async read(body, ctx = {}) {
      const entity = ctx.entity || null;
      const current = await stored(entity);
      const values = {};
      const translations = {};
      const errors = {};
      for (const d of await defs()) {
        const name = PREFIX + d.field_key;
        // Nicht im Formular (z. B. Formular stammt aus der Zeit vor dem Einschalten des Felds):
        // gespeicherten Wert nicht anfassen
        if (!Object.prototype.hasOwnProperty.call(body, name)) continue;
        const r = parseValue(d, formValue(body[name]), current[d.id]);
        if (r.error) errors[name] = r.error;
        else values[d.id] = r.value;
        // Bei veröffentlichten Einträgen dürfen Pflichtfelder nicht geleert werden
        if (!r.error && d.is_required && r.value == null && entity && entity.status === 'published')
          errors[name] = 'Pflichtfeld, solange veröffentlicht.';
        const t = readTranslations(d, body);
        Object.assign(errors, t.errors);
        if (t.values) translations[d.id] = t.values;
      }
      return { values: { set: values, translations }, errors };
    },

    // Nur aktive Felder werden geschrieben; Werte deaktivierter Felder bleiben erhalten.
    // Ohne deutschen Wert gibt es auch keine Übersetzungen.
    async save(conn, entityId, data) {
      const { set = {}, translations = {} } = data || {};
      for (const [fieldId, value] of Object.entries(set)) {
        await repo.setValue(conn, target, entityId, fieldId, value);
        if (value == null) await repo.setTranslatedValue(conn, target.type, entityId, fieldId, null, null);
      }
      for (const [fieldId, langs] of Object.entries(translations)) {
        if (set[fieldId] === null) continue;
        for (const [lang, value] of Object.entries(langs)) await repo.setTranslatedValue(conn, target.type, entityId, fieldId, lang, value);
      }
    },

    async copy(conn, fromId, toId) {
      await repo.copyValues(conn, target, fromId, toId);
      await repo.copyTranslatedValues(conn, target.type, fromId, toId);
    },

    async publishErrors(entityId) {
      const required = (await defs()).filter((d) => d.is_required);
      if (!required.length) return [];
      const current = (await valueMap(target, [entityId]))[entityId] || {};
      const missing = required.filter((d) => current[d.id] == null).map((d) => d.label);
      return missing.length ? [`Pflichtfelder fehlen: ${missing.join(', ')}.`] : [];
    },

    async output(entityIds, { publicOnly = true, lang } = {}) {
      lang = i18n.pick(lang);
      const list = await localizeDefs((await defs()).filter((d) => !publicOnly || d.is_public), lang);
      const map = await valueMap(target, entityIds);
      const trs = lang === i18n.MAIN ? {} : await translatedMap(target.type, entityIds, lang);
      const out = {};
      for (const id of entityIds) {
        const vals = map[id] || {};
        const t = trs[id] || {};
        out[id] = list.filter((d) => vals[d.id] != null).map((d) => outputItem(d, vals[d.id], (t[d.id] || {})[lang]));
      }
      return out;
    },
  };
}

/* ---------- Erweiterung für erbende Einträge (z. B. Termine einer Veranstaltung) ---------- */

/**
 * Erbende Einträge übernehmen die Werte ihres übergeordneten Eintrags live. Nur Felder mit
 * child_override („Termine können abweichen“) dürfen einen eigenen Wert haben; er steht in
 * target.children.table. Ja/Nein speichert hier auch „0“, damit ein Termin ein „Ja“ der
 * Veranstaltung mit „Nein“ überschreiben kann.
 */
function makeChildExtension(target, isEnabled) {
  const ch = target.children;
  const childTarget = { type: target.type, table: ch.table, fk: ch.fk };
  const defs = () => repo.listDefinitions(target, { activeOnly: true });
  const parentIdOf = (entity) => (entity ? entity[ch.parentKey] : null);

  function parseOwn(d, raw, current) {
    if (d.type === 'boolean') return { value: raw === '1' || raw === '0' ? raw : null };
    return parseValue(d, raw, current);
  }

  return {
    name: 'fields',
    formView: 'custom-fields/_child_form',
    publicView: 'custom-fields/_child_public', // zeigt nur abweichende Werte; die übrigen stehen bei der Veranstaltung
    isEnabled,

    async form(entity, body) {
      const all = await defs();
      const own = entity && entity.id ? (await valueMap(childTarget, [entity.id]))[entity.id] || {} : {};
      const pid = parentIdOf(entity);
      const parent = pid ? (await valueMap(target, [pid]))[pid] || {} : {};
      const items = all.filter((d) => d.child_override).map((d) => {
        const name = PREFIX + d.field_key;
        const value = body ? formValue(body[name]) : own[d.id];
        const inherited = parent[d.id];
        return {
          def: d, name, value: value == null ? '' : value,
          inherited: inherited == null ? null : d.type === 'richtext' ? toPlainText(inherited) : displayValue(d, inherited),
        };
      });
      return { target: { type: target.type, label: target.label, singular: target.singular, children: ch }, items, total: all.length };
    },

    async read(body, ctx = {}) {
      const entity = ctx.entity || null;
      const current = entity && entity.id ? (await valueMap(childTarget, [entity.id]))[entity.id] || {} : {};
      const values = {};
      const errors = {};
      for (const d of (await defs()).filter((x) => x.child_override)) {
        const name = PREFIX + d.field_key;
        if (!Object.prototype.hasOwnProperty.call(body, name)) continue;
        const r = parseOwn(d, formValue(body[name]), current[d.id]);
        if (r.error) errors[name] = r.error;
        else values[d.id] = r.value;
      }
      return { values, errors };
    },

    async save(conn, entityId, values) {
      for (const [fieldId, value] of Object.entries(values || {})) await repo.setValue(conn, childTarget, entityId, fieldId, value);
    },

    async copy(conn, fromId, toId) {
      await repo.copyValues(conn, childTarget, fromId, toId);
    },

    /** Werte des übergeordneten Eintrags, wo erlaubt durch eigene ersetzt (overridden: true) */
    async output(entityIds, { publicOnly = true, lang } = {}) {
      lang = i18n.pick(lang);
      const list = await localizeDefs((await defs()).filter((d) => !publicOnly || d.is_public), lang);
      const parentOf = await ch.parentIds(entityIds);
      const parentIds = [...new Set(Object.values(parentOf))];
      const parentVals = await valueMap(target, parentIds);
      const parentTr = lang === i18n.MAIN ? {} : await translatedMap(target.type, parentIds, lang);
      const ownVals = await valueMap(childTarget, entityIds);
      const out = {};
      for (const id of entityIds) {
        const p = parentVals[parentOf[id]] || {};
        const o = ownVals[id] || {};
        out[id] = list
          .map((d) => {
            const own = d.child_override ? o[d.id] : null;
            const value = own != null ? own : p[d.id];
            if (value == null || (d.type === 'boolean' && value === '0' && own == null)) return null;
            // Eigene Werte der Termine haben (noch) keine Übersetzung; geerbte die der Veranstaltung
            const translated = own != null ? undefined : ((parentTr[parentOf[id]] || {})[d.id] || {})[lang];
            return { ...outputItem(d, value, translated), overridden: own != null };
          })
          .filter(Boolean);
      }
      return out;
    },
  };
}

/* ---------- Platzhalter in Nachrichten (Modul messages) ---------- */

/** Inhaltsfelder der Veranstaltungen als Platzhalter {{feld_<schlüssel>}} */
const mailPlaceholders = {
  module: 'custom-fields',
  async list() {
    const [rows] = await db.query("SELECT field_key, label, type FROM field_definitions WHERE entity_type = 'event' AND is_active = 1 ORDER BY sort_order, label");
    return rows.map((d) => ({ key: `feld_${d.field_key}`, label: `Inhaltsfeld „${d.label}“ der Veranstaltung (Wert des Termins, wo er abweicht; leer ohne Wert)`, block: d.type === 'richtext' }));
  },
  // Werte des Termins der Buchung (wo er abweichen darf), sonst der Veranstaltung; in der Sprache der Mail
  async values(b, lang) {
    const [defs] = await db.query("SELECT * FROM field_definitions WHERE entity_type = 'event' AND is_active = 1");
    if (!defs.length) return {};
    const list = await localizeDefs(defs, lang);
    const [ev] = await db.query('SELECT field_id, value FROM event_field_values WHERE event_id = ?', [b.event_id]);
    const [oc] = b.occurrence_id ? await db.query('SELECT field_id, value FROM event_occurrence_field_values WHERE occurrence_id = ?', [b.occurrence_id]) : [[]];
    const trs = lang === i18n.MAIN ? {} : (await translatedMap('event', [b.event_id], lang))[b.event_id] || {};
    const out = {};
    for (const d of list) {
      const own = d.child_override ? oc.find((x) => x.field_id === d.id) : null;
      const v = own || ev.find((x) => x.field_id === d.id);
      const key = `feld_${d.field_key}`;
      if (!v || v.value == null || v.value === '') { out[key] = d.type === 'richtext' ? { html: '' } : ''; continue; }
      const item = outputItem(d, v.value, own ? undefined : (trs[d.id] || {})[lang]);
      out[key] = d.type === 'richtext' ? { html: item.value } : item.display;
    }
    return out;
  },
};

module.exports = {
  mailPlaceholders,
  tr, localizeDefs, makeChildExtension,
  TYPES, PREFIX, readDefinitionInput, definitionToForm, getDefinitionOr404,
  createDefinition, updateDefinition, deleteDefinition, makeExtension,
};
