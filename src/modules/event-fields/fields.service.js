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

function readDefinitionInput(body, existing) {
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
  v.occurrence_override = body.occurrence_override === '1' ? 1 : 0;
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
    occurrence_override: d.occurrence_override ? '1' : '',
    is_active: d.is_active ? '1' : '',
    sort_order: String(d.sort_order),
  };
}

async function getDefinitionOr404(id) {
  const d = await repo.findDefinition(id);
  if (!d) throw new HttpError(404, 'Feld nicht gefunden');
  return d;
}

async function createDefinition(body, user) {
  const { values, errors } = readDefinitionInput(body, null);
  if (!errors.field_key && (await repo.keyExists(values.field_key)))
    errors.field_key = 'Diesen Schlüssel gibt es schon.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) values.sort_order = await repo.nextSortOrder();
  const id = crypto.randomUUID();
  await repo.insertDefinition(id, values, user.id);
  return id;
}

async function updateDefinition(id, body, user) {
  const existing = await getDefinitionOr404(id);
  const { values, errors } = readDefinitionInput(body, existing);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) values.sort_order = existing.sort_order;
  await repo.updateDefinition(id, values, user.id);
}

/** Löschen nur, solange keine Veranstaltung einen Wert hat. Sonst deaktivieren. */
async function deleteDefinition(id) {
  const d = await getDefinitionOr404(id);
  if (d.value_count > 0)
    throw new ValidationError({ delete: `Das Feld ist bei ${d.value_count} Veranstaltung(en) ausgefüllt. Deaktivieren Sie es stattdessen.` });
  await repo.deleteDefinition(id);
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
      return { value: raw === '1' ? '1' : '0' };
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

async function valueMap(eventIds) {
  const map = {};
  for (const r of await repo.valuesFor(eventIds)) (map[r.event_id] ||= {})[r.field_id] = r.value;
  return map;
}

/* ---------- Erweiterung für Veranstaltungen ---------- */

const extension = {
  name: 'fields',
  formView: 'event-fields/_event_form',
  publicView: 'event-fields/_public',

  async form(event, body) {
    const defs = await repo.listDefinitions({ activeOnly: true });
    const stored = event ? (await valueMap([event.id]))[event.id] || {} : {};
    return defs.map((d) => {
      const name = PREFIX + d.field_key;
      let value;
      if (body) value = d.type === 'boolean' ? (body[name] === '1' ? '1' : '0') : body[name];
      else value = stored[d.id];
      return { def: d, name, value: value == null ? '' : value, stored: stored[d.id] ?? null };
    });
  },

  async read(body, { event }) {
    const defs = await repo.listDefinitions({ activeOnly: true });
    const stored = event ? (await valueMap([event.id]))[event.id] || {} : {};
    const values = {};
    const errors = {};
    for (const d of defs) {
      const name = PREFIX + d.field_key;
      const r = parseValue(d, body[name], stored[d.id]);
      if (r.error) errors[name] = r.error;
      else values[d.id] = r.value;
      // Bei veröffentlichten Veranstaltungen dürfen Pflichtfelder nicht geleert werden
      if (!r.error && d.is_required && r.value == null && event && event.status === 'published')
        errors[name] = 'Pflichtfeld für veröffentlichte Veranstaltungen.';
    }
    return { values, errors };
  },

  // Nur aktive Felder werden geschrieben; Werte deaktivierter Felder bleiben erhalten
  async save(conn, eventId, values) {
    for (const [fieldId, value] of Object.entries(values || {})) await repo.setValue(conn, eventId, fieldId, value);
  },

  async publishErrors(eventId) {
    const defs = (await repo.listDefinitions({ activeOnly: true })).filter((d) => d.is_required);
    if (!defs.length) return [];
    const stored = (await valueMap([eventId]))[eventId] || {};
    const missing = defs.filter((d) => stored[d.id] == null).map((d) => d.label);
    return missing.length ? [`Pflichtfelder fehlen: ${missing.join(', ')}.`] : [];
  },

  async output(eventIds, { publicOnly = true } = {}) {
    const defs = (await repo.listDefinitions({ activeOnly: true })).filter((d) => !publicOnly || d.is_public);
    const map = await valueMap(eventIds);
    const out = {};
    for (const id of eventIds) {
      const vals = map[id] || {};
      out[id] = defs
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

module.exports = {
  TYPES, PREFIX, keyFrom, readDefinitionInput, definitionToForm, getDefinitionOr404,
  createDefinition, updateDefinition, deleteDefinition, extension,
};
