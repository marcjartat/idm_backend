const crypto = require('crypto');
const repo = require('./fields.repository');
const { text, int } = require('../../lib/input');
const { richText, toPlainText } = require('../../lib/richtext');
const { HttpError, ValidationError } = require('../../lib/errors');

const TYPES = {
  richtext: 'Text mit Formatierung',
  text: 'Kurzer Text',
  number: 'Zahl',
  boolean: 'Ja/Nein',
  select: 'Auswahl',
};
const KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;
const PREFIX = 'xf_'; // Formularfelder der Inhaltsfelder: xf_<field_key>

function keyFrom(label) {
  return String(label || '')
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[_0-9]+|_+$/g, '')
    .slice(0, 64);
}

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
    v.field_key = text(body.field_key) || keyFrom(v.label);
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
  return { values: v, errors };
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
  const { values, errors } = readDefinitionInput(target, body, null);
  if (!errors.field_key && (await repo.keyExists(target, values.field_key)))
    errors.field_key = 'Diesen Schlüssel gibt es schon.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) values.sort_order = await repo.nextSortOrder(target);
  const id = crypto.randomUUID();
  await repo.insertDefinition(target, id, values, user.id);
  return id;
}

async function updateDefinition(target, id, body, user) {
  const existing = await getDefinitionOr404(target, id);
  const { values, errors } = readDefinitionInput(target, body, existing);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) values.sort_order = existing.sort_order;
  await repo.updateDefinition(target, id, values, user.id);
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
  if (def.type === 'number') return Number(value).toLocaleString('de-AT');
  if (def.type === 'boolean') return value === '1' ? 'Ja' : 'Nein';
  return value;
}

async function valueMap(target, entityIds) {
  const map = {};
  for (const r of await repo.valuesFor(target, entityIds)) (map[r.entity_id] ||= {})[r.field_id] = r.value;
  return map;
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
      const items = (await defs()).map((d) => {
        const name = PREFIX + d.field_key;
        let value;
        if (body) value = formValue(body[name]);
        else value = values[d.id];
        return { def: d, name, value: value == null ? '' : value };
      });
      return { target: { type: target.type, label: target.label, children: target.children || null }, items };
    },

    async read(body, ctx = {}) {
      const entity = ctx.entity || null;
      const current = await stored(entity);
      const values = {};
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
      }
      return { values, errors };
    },

    // Nur aktive Felder werden geschrieben; Werte deaktivierter Felder bleiben erhalten
    async save(conn, entityId, values) {
      for (const [fieldId, value] of Object.entries(values || {})) await repo.setValue(conn, target, entityId, fieldId, value);
    },

    async publishErrors(entityId) {
      const required = (await defs()).filter((d) => d.is_required);
      if (!required.length) return [];
      const current = (await valueMap(target, [entityId]))[entityId] || {};
      const missing = required.filter((d) => current[d.id] == null).map((d) => d.label);
      return missing.length ? [`Pflichtfelder fehlen: ${missing.join(', ')}.`] : [];
    },

    async output(entityIds, { publicOnly = true } = {}) {
      const list = (await defs()).filter((d) => !publicOnly || d.is_public);
      const map = await valueMap(target, entityIds);
      const out = {};
      for (const id of entityIds) {
        const vals = map[id] || {};
        out[id] = list
          .filter((d) => vals[d.id] != null)
          .map((d) => ({
            key: d.field_key,
            label: d.label,
            type: d.type,
            value: apiValue(d, vals[d.id]),
            // richtext: value ist HTML, text der reine Text; sonst display = formatierte Anzeige
            ...(d.type === 'richtext' ? { text: toPlainText(vals[d.id]) } : { display: displayValue(d, vals[d.id]) }),
          }));
      }
      return out;
    },
  };
}

module.exports = {
  TYPES, PREFIX, keyFrom, readDefinitionInput, definitionToForm, getDefinitionOr404,
  createDefinition, updateDefinition, deleteDefinition, makeExtension,
};
