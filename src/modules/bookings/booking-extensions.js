// Erweiterungspunkte der Buchungen. Optionale Module (z. B. Voraussetzungen) hängen sich ein, ohne
// dass das Buchungsmodul sie kennt. Eine Erweiterung ist ein Objekt mit beliebigen dieser Teile:
//   name                       eindeutiger Name
//   isEnabled()                → false blendet die Erweiterung aus
//   formData(occurrence)       → Daten für das öffentliche Buchungsformular oder null (nichts abzufragen)
//   participantView            EJS-Partial je teilnehmender Person: { ext, i, errors }
//                              Felder heißen p<i>_<name>; Dateien ebenso (Formular ist multipart)
//   read(body, ctx)            → { values, errors }  ctx: { occurrence, data, participants, files }
//                              participants: [{ index, first_name, last_name }]; Fehler unter p<i> oder eigenem Schlüssel
//   save(conn, booking, participantIds, values)  in der Transaktion der Buchung; participantIds in Reihenfolge
//   adminData(booking, participants) → Daten für adminView (Detailseite in der Verwaltung)
//   adminView                  EJS-Partial: { ext, booking }
//   publicData(booking, participants) → Daten für publicView (Seite der Buchenden, z. B. Nachweise nachreichen)
//   publicView                 EJS-Partial: { ext, booking, token }
//   cancelData(booking)        → Daten für cancelView oder null; cancelView: Felder im Formular „Stornieren“ { ext, booking }
//   onCancel(conn, booking, body, user)  in der Transaktion der Stornierung (darf mit ValidationError abbrechen)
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

/** [{ name, view, data }] für das Buchungsformular (nur Erweiterungen mit Daten) */
async function formSections(occurrence) {
  const out = [];
  for (const ext of active()) {
    if (!ext.formData || !ext.participantView) continue;
    const data = await ext.formData(occurrence);
    if (data) out.push({ name: ext.name, view: ext.participantView, data });
  }
  return out;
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
    Object.assign(errors, r.errors);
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

async function onCancel(conn, booking, body, user) {
  for (const ext of active()) if (ext.onCancel) await ext.onCancel(conn, booking, body, user);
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

module.exports = { extend, formSections, read, save, adminSections, publicSections, cancelSections, onCancel, apiOptions, fromJson, apiData };
