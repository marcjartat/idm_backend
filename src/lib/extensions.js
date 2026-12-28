// Erweiterungspunkte für eine Entität (Veranstaltungen, Orte, …). Optionale Module (z. B. Inhaltsfelder,
// später Preise oder Raumpläne) melden sich bei der Entität an, ohne dass diese sie kennen muss.
// Jede Entität erzeugt sich mit create() ihren eigenen Satz:
//   const extensions = require('../../lib/extensions').create();
//
// Eine Erweiterung ist ein Objekt mit beliebigen dieser Funktionen:
//   name                          eindeutiger Name, zugleich Schlüssel in der API-Ausgabe (nicht reserviert)
//   form(entity, body)            → Daten für den Formularabschnitt (body nur nach Eingabefehlern)
//   formView                      EJS-Partial für den Abschnitt, bekommt { ext: Daten, errors }
//   read(body, { entity })        → { values, errors }  Formular lesen und prüfen (entity null beim Anlegen)
//   save(conn, entityId, values)  gelesene Werte in der Transaktion der Entität speichern
//   copy(conn, fromId, toId)      eigene Daten beim Duplizieren eines Eintrags mitkopieren
//   publishErrors(entityId)       → string[]  Gründe, warum nicht veröffentlicht werden darf
//   warnings(entity)              → [{ text, href }]  Hinweise oben im Formular eines gespeicherten Eintrags; verhindern nichts
//   deleteErrors(entityId)        → string[]  Gründe, warum nicht gelöscht werden darf (z. B. Buchungen vorhanden)
//   cancelView, cancelForm(entity, user)  EJS-Partial und Daten für das Formular „Absagen“ (null = kein Abschnitt); data-confirm an
//                                 angehakten Feldern ergänzt die Rückfrage
//   onCancelled(entityId, body, user) → string[]  nach dem Absagen; Meldungen, was nicht geklappt hat
//   output(entityIds, { publicOnly }) → { [entityId]: Daten }  für öffentliche Ansicht und API
//   isEnabled()                   → false blendet die Erweiterung aus (ausgeschaltetes Modul)
//   publicView                    EJS-Partial für die öffentliche Detailseite, bekommt { ext: Daten }
//   badges(data)                  → [{ text, b: { bg, fg } | null }]  Badges für Listen, aus der Ausgabe von output()
//   filter(query)                 → IDs, auf die eine Liste eingeschränkt wird (z. B. ?category=…), oder null

/**
 * reserved: Namen, die eine Erweiterung nicht tragen darf, weil sie in der API-Ausgabe
 * Grundfelder der Entität überschreiben würden (z. B. id, title).
 */
function create({ reserved = [] } = {}) {
  const list = [];
  // Nur Erweiterungen aktiver Module (isEnabled fehlt = immer aktiv)
  const active = () => list.filter((ext) => !ext.isEnabled || ext.isEnabled());

  function extend(ext) {
    if (!ext || !ext.name) throw new Error('Erweiterung braucht einen Namen');
    if (reserved.includes(ext.name)) throw new Error(`Erweiterungsname ${ext.name} ist reserviert`);
    if (list.some((e) => e.name === ext.name)) throw new Error(`Erweiterung ${ext.name} ist schon angemeldet`);
    list.push(ext);
  }

  async function formSections(event, body = null) {
    const out = [];
    for (const ext of active()) {
      if (!ext.formView) continue;
      out.push({ name: ext.name, view: ext.formView, data: ext.form ? await ext.form(event, body) : {} });
    }
    return out;
  }

  /** Liest alle Erweiterungen; Fehler werden gesammelt, damit alles auf einmal angezeigt wird. */
  async function read(body, ctx) {
    const values = {};
    const errors = {};
    for (const ext of active()) {
      if (!ext.read) continue;
      const r = await ext.read(body, ctx);
      values[ext.name] = r.values;
      Object.assign(errors, r.errors);
    }
    return { values, errors };
  }

  async function save(conn, eventId, values) {
    for (const ext of active()) if (ext.save) await ext.save(conn, eventId, values[ext.name]);
  }

  async function copy(conn, fromId, toId) {
    for (const ext of active()) if (ext.copy) await ext.copy(conn, fromId, toId);
  }

  async function publishErrors(eventId) {
    const out = [];
    for (const ext of active()) if (ext.publishErrors) out.push(...(await ext.publishErrors(eventId)));
    return out;
  }

  async function warnings(entity) {
    const out = [];
    for (const ext of active()) if (ext.warnings) out.push(...(await ext.warnings(entity)));
    return out;
  }

  async function deleteErrors(id) {
    const out = [];
    for (const ext of active()) if (ext.deleteErrors) out.push(...(await ext.deleteErrors(id)));
    return out;
  }

  async function cancelSections(entity, user) {
    const out = [];
    for (const ext of active()) {
      const data = ext.cancelForm ? await ext.cancelForm(entity, user) : null;
      if (data) out.push({ name: ext.name, view: ext.cancelView, data });
    }
    return out;
  }

  async function onCancelled(id, body, user) {
    const out = [];
    for (const ext of active()) if (ext.onCancelled) out.push(...(await ext.onCancelled(id, body, user)));
    return out;
  }

  /** { [eventId]: { [Erweiterung]: Daten } } */
  async function output(eventIds, opts) {
    const out = Object.fromEntries(eventIds.map((id) => [id, {}]));
    for (const ext of active()) {
      if (!ext.output) continue;
      const data = await ext.output(eventIds, opts);
      for (const id of eventIds) if (data[id] !== undefined) out[id][ext.name] = data[id];
    }
    return out;
  }

  /**
   * Einschränkung einer Liste über Abfrageparameter (z. B. /api/events?category=…).
   * → Set erlaubter IDs, oder null, wenn kein Filter greift. Mehrere Filter gelten gemeinsam (UND).
   */
  async function filterIds(query) {
    let ids = null;
    for (const ext of active()) {
      if (!ext.filter) continue;
      const r = await ext.filter(query || {});
      if (r == null) continue;
      const set = new Set(r);
      ids = ids ? new Set([...ids].filter((x) => set.has(x))) : set;
    }
    return ids;
  }

  /** Badges aller Erweiterungen für einen Eintrag in Listen; data = Ausgabe von output() für diesen Eintrag. */
  function listBadges(data = {}) {
    return active()
      .filter((ext) => ext.badges && data[ext.name] !== undefined)
      .flatMap((ext) => ext.badges(data[ext.name]));
  }

  /** Abschnitte für die öffentliche Detailseite aus der Ausgabe einer Veranstaltung. */
  function publicSections(data = {}) {
    return active()
      .filter((ext) => ext.publicView && data[ext.name] !== undefined)
      .map((ext) => ({ name: ext.name, view: ext.publicView, data: data[ext.name] }));
  }

  return { extend, formSections, read, save, copy, publishErrors, warnings, deleteErrors, cancelSections, onCancelled, output, publicSections, filterIds, listBadges };
}

module.exports = { create };
