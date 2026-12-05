const modules = require('./modules');

// Ziele optionaler Module: Entitäten, die z. B. Inhaltsfelder oder Kategorien bekommen können.
//
// Ein Modul bietet sich als Ziel an, indem es in seiner Moduldefinition ein Objekt unter dem
// Schlüssel des anbietenden Moduls angibt (z. B. fieldTarget, categoryTarget):
//   {
//     type:     'event'               fester Typname, z. B. in field_definitions.entity_type
//     label:    'Veranstaltungen'     Reiter in der Verwaltung
//     singular: 'Veranstaltung'
//     table:    'event_field_values'  Tabelle des Ziels (Werte, Zuordnungen …)
//     fk:       'event_id'            Spalte mit dem Fremdschlüssel auf die Entität
//     children: { label: 'Termine' }  optional: Einträge, die vom Ziel erben
//   }
// und eine Funktion extend(ext) mit dem Erweiterungsvertrag aus src/lib/extensions.js.
// Die Tabelle des Ziels legt eine Migration an.
const IDENT_RE = /^[a-z][a-z0-9_]{0,63}$/;

function create(prop) {
  const targets = new Map();

  /** Ziele einsammeln; einmal in register() des anbietenden Moduls aufrufen. */
  function collect() {
    for (const m of modules.all()) {
      const t = m[prop];
      if (!t) continue;
      if (!IDENT_RE.test(t.type) || !IDENT_RE.test(t.table) || !IDENT_RE.test(t.fk))
        throw new Error(`Ungültiges ${prop} in Modul ${m.name}`);
      if (typeof m.extend !== 'function') throw new Error(`Modul ${m.name} bietet ${prop}, aber kein extend()`);
      if (targets.has(t.type)) throw new Error(`${prop} ${t.type} ist doppelt`);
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

  return { collect, active, get };
}

module.exports = { create };
