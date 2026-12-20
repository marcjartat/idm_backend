// Erweiterungspunkte der Buchungen. Optionale Module (z. B. Voraussetzungen) hängen sich ein, ohne
// dass das Buchungsmodul sie kennt. Eine Erweiterung ist ein Objekt mit beliebigen dieser Teile:
//   name                       eindeutiger Name
//   isEnabled()                → false blendet die Erweiterung aus
//   formData(occurrence, { persons, admin }) → Daten für das Buchungsformular oder null (nichts abzufragen);
//                              persons false: nur Anzahl, keine Personen (dann zählt nur bookingView); admin: Buchen in der Verwaltung
//   participantView            EJS-Partial je teilnehmender Person: { ext, i, form, errors }
//   bookingView                EJS-Partial einmal je Buchung (unter den Angaben der buchenden Person): { ext, form, errors }
//                              Felder heißen p<i>_<name>; Dateien ebenso (Formular ist multipart)
//   read(body, ctx)            → { values, errors }  ctx: { occurrence, data, participants, files, lang, admin }
//                              participants: [{ index, first_name, last_name }]; Fehler unter p<i> oder eigenem Schlüssel
//   save(conn, booking, participantIds, values)  in der Transaktion der Buchung; participantIds in Reihenfolge
//   adminData(booking, participants) → Daten für adminView (Detailseite in der Verwaltung)
//   adminView                  EJS-Partial: { ext, booking }
//   publicData(booking, participants) → Daten für publicView (Seite der Buchenden, z. B. Nachweise nachreichen)
//   publicView                 EJS-Partial: { ext, booking, token }
//   cancelData(booking)        → Daten für cancelView oder null; cancelView: Felder im Formular „Stornieren“ { ext, booking }
//   onCancel(conn, booking, body, user, { by })  in der Transaktion der Stornierung (darf mit ValidationError abbrechen);
//                              by: 'admin' oder 'booker' (selbst storniert über den Link, user null, body leer)
// Buchung ändern (Verwaltung und Buchende über den Link):
//   editForm(booking, participant, { admin }) → { data, form } oder null: Daten für participantView beim Ändern einer Person
//                              (admin: Verwaltung, sonst Buchende über den Link)
//                              (Index e, Felder pe_<name>) und die bisherigen Werte als Formularwerte
//   editRead(body, { data, participant, lang, admin }) → { values, errors } (Fehler unter pe)
//   editSave(conn, booking, participant, values) → true, wenn sich etwas geändert hat
//   editJson(json, body, data) JSON einer Änderung (PATCH) in Formularfelder übersetzen
//   onParticipantChange(conn, booking, before, after)  Person geändert; nameChanged: andere Person (Austausch)
//   onReduce(conn, booking, { participant, oldTotal, newTotal, refund, by, user })  Person storniert, Summe neu;
//                              refund: bar bzw. online Bezahltes, das zu erstatten ist (Gutschein-Anteil geht zurück auf den Gutschein)
// API (JSON statt Formular):
//   (lang: Sprache der Anfrage, für Texte über lib/i18n)
//   apiOptions(data, lang)     → was GET …/bookings/options unter dem Namen der Erweiterung zeigt (data aus formData)
//   fromJson(json, body, files, data)  JSON einer Buchung in Formularfelder übersetzen (body und files ändern),
//                              damit read() dieselben Prüfungen macht. json: { booker, participants }, je Person
//                              mit Index wie im Formular (self bzw. 0, 1, …)
//   apiData(booking, participants, lang) → was GET /api/bookings/:token unter dem Namen der Erweiterung zeigt
const list = [];
const active = () => list.filter((e) => !e.isEnabled || e.isEnabled());

function extend(ext) {
  if (!ext || !ext.name) throw new Error('Erweiterung braucht einen Namen');
  if (list.some((e) => e.name === ext.name)) throw new Error(`Erweiterung ${ext.name} ist schon angemeldet`);
  list.push(ext);
}

/**
 * [{ name, view, bookingView, data }] für das Buchungsformular (nur Erweiterungen mit Daten).
 * view: Teil je Person (null ohne Personen), bookingView: Teil je Buchung oder null
 */
async function formSections(occurrence, { persons = true, admin = false } = {}) {
  const out = [];
  for (const ext of active()) {
    if (!ext.formData || !(ext.participantView || ext.bookingView)) continue;
    if (!persons && !ext.bookingView) continue;
    const data = await ext.formData(occurrence, { persons, admin });
    if (data) out.push({ name: ext.name, view: persons ? ext.participantView || null : null, bookingView: ext.bookingView || null, data });
  }
  return out;
}

/** Fehler zusammenführen; mehrere Meldungen zum selben Schlüssel (z. B. p0) hintereinander */
function mergeErrors(target, more) {
  for (const [k, v] of Object.entries(more || {})) target[k] = target[k] ? `${target[k]} ${v}` : v;
  return target;
}

async function read(body, ctx, sections) {
  const values = {};
  const errors = {};
  for (const ext of active()) {
    if (!ext.read) continue;
    const s = sections.find((x) => x.name === ext.name);
    if (!s) continue;
    const r = await ext.read(body, { ...ctx, data: s.data });
    values[ext.name] = r.values;
    mergeErrors(errors, r.errors);
  }
  return { values, errors };
}

async function save(conn, booking, participantIds, values) {
  for (const ext of active()) if (ext.save && values[ext.name] !== undefined) await ext.save(conn, booking, participantIds, values[ext.name]);
}

async function adminSections(booking, participants) {
  const out = [];
  for (const ext of active()) {
    if (!ext.adminView || !ext.adminData) continue;
    const data = await ext.adminData(booking, participants);
    if (data) out.push({ name: ext.name, view: ext.adminView, data });
  }
  return out;
}

/** lang: Sprache der Seite (Standard: Sprache der Buchung) */
async function publicSections(booking, participants, lang = booking.lang) {
  const out = [];
  for (const ext of active()) {
    if (!ext.publicView || !ext.publicData) continue;
    const data = await ext.publicData(booking, participants, lang);
    if (data) out.push({ name: ext.name, view: ext.publicView, data });
  }
  return out;
}

/** [{ name, view, data }] für das Formular „Stornieren“ in der Verwaltung */
async function cancelSections(booking) {
  const out = [];
  for (const ext of active()) {
    if (!ext.cancelView || !ext.cancelData) continue;
    const data = await ext.cancelData(booking);
    if (data) out.push({ name: ext.name, view: ext.cancelView, data });
  }
  return out;
}

async function onCancel(conn, booking, body, user, opts = { by: 'admin' }) {
  for (const ext of active()) if (ext.onCancel) await ext.onCancel(conn, booking, body, user, opts);
}

/** [{ name, view, data, form }] zum Ändern einer Person (nur Erweiterungen mit participantView und editForm) */
async function editSections(booking, participant, { admin = false } = {}) {
  const out = [];
  for (const ext of active()) {
    if (!ext.editForm || !ext.participantView) continue;
    const r = await ext.editForm(booking, participant, { admin });
    if (r) out.push({ name: ext.name, view: ext.participantView, data: r.data, form: r.form || {} });
  }
  return out;
}

function editJson(json, body, sections) {
  for (const ext of active()) {
    const s = ext.editJson && sections.find((x) => x.name === ext.name);
    if (s) ext.editJson(json, body, s.data);
  }
}

async function editRead(body, ctx, sections) {
  const values = {};
  const errors = {};
  for (const ext of active()) {
    const s = ext.editRead && sections.find((x) => x.name === ext.name);
    if (!s) continue;
    const r = await ext.editRead(body, { ...ctx, data: s.data });
    values[ext.name] = r.values;
    mergeErrors(errors, r.errors);
  }
  return { values, errors };
}

/** → true, wenn eine Erweiterung etwas geändert hat */
async function editSave(conn, booking, participant, values) {
  let changed = false;
  for (const ext of active()) {
    if (ext.editSave && values[ext.name] !== undefined && await ext.editSave(conn, booking, participant, values[ext.name])) changed = true;
  }
  return changed;
}

async function onParticipantChange(conn, booking, before, after) {
  for (const ext of active()) if (ext.onParticipantChange) await ext.onParticipantChange(conn, booking, before, after);
}

async function onReduce(conn, booking, ctx) {
  for (const ext of active()) if (ext.onReduce) await ext.onReduce(conn, booking, ctx);
}

/** { name: apiOptions(data) } für die Abschnitte des Formulars */
function apiOptions(sections, lang) {
  const out = {};
  for (const ext of active()) {
    if (!ext.apiOptions) continue;
    const s = sections.find((x) => x.name === ext.name);
    if (s) out[ext.name] = ext.apiOptions(s.data, lang);
  }
  return out;
}

function fromJson(json, body, files, sections) {
  for (const ext of active()) {
    if (!ext.fromJson) continue;
    const s = sections.find((x) => x.name === ext.name);
    if (s) ext.fromJson(json, body, files, s.data);
  }
}

async function apiData(booking, participants, lang) {
  const out = {};
  for (const ext of active()) {
    if (!ext.apiData) continue;
    const data = await ext.apiData(booking, participants, lang);
    if (data) out[ext.name] = data;
  }
  return out;
}

module.exports = {
  extend, formSections, mergeErrors, read, save, adminSections, publicSections, cancelSections, onCancel, apiOptions, fromJson, apiData,
  editSections, editJson, editRead, editSave, onParticipantChange, onReduce,
};
