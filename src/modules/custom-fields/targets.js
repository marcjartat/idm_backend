const modules = require('../../lib/modules');

// Ziele der Inhaltsfelder: Entitäten, für die Felder festgelegt werden können.
//
// Ein Modul bietet sich als Ziel an, indem es in seiner Moduldefinition angibt:
//   fieldTarget: {
//     type:     'event'               Wert in field_definitions.entity_type, fest
//     label:    'Veranstaltungen'     Reiter in der Verwaltung
//     singular: 'Veranstaltung'
//     table:    'event_field_values'  Wertetabelle (entity_fk, field_id, value, updated_at)
//     fk:       'event_id'            Spalte mit dem Fremdschlüssel auf die Entität
//     children: { label: 'Termine' }  optional: Einträge, die Werte erben und abweichen dürfen
//   }
// und eine Funktion extend(ext) mit dem Erweiterungsvertrag aus src/lib/extensions.js
// (form, read, save, publishErrors, output, formView, publicView, isEnabled).
//
// Die Wertetabelle legt das Zielmodul in seiner eigenen Migration an.
const TYPE_RE = /^[a-z][a-z0-9_]{0,63}$/;
const IDENT_RE = /^[a-z][a-z0-9_]{0,63}$/;
const targets = new Map();

function collect() {
  for (const m of modules.all()) {
    const t = m.fieldTarget;
    if (!t) continue;
    if (!TYPE_RE.test(t.type) || !IDENT_RE.test(t.table) || !IDENT_RE.test(t.fk))
      throw new Error(`Ungültiges fieldTarget in Modul ${m.name}`);
    if (typeof m.extend !== 'function') throw new Error(`Modul ${m.name} bietet fieldTarget, aber kein extend()`);
    if (targets.has(t.type)) throw new Error(`fieldTarget ${t.type} ist doppelt`);
    targets.set(t.type, { ...t, module: m.name, extend: m.extend });
  }
  return [...targets.values()];
}

/** Aktive Ziele (Zielmodul eingeschaltet), in der Reihenfolge der Module. */
function active() {
  return [...targets.values()].filter((t) => modules.isEnabled(t.module));
}

/** Ziel zu einem Typ oder null, wenn unbekannt oder ausgeschaltet. */
function get(type) {
  const t = targets.get(type);
  return t && modules.isEnabled(t.module) ? t : null;
}

module.exports = { collect, active, get };
