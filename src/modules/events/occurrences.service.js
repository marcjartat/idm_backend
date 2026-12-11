const crypto = require('crypto');
const config = require('../../config');
const { withTransaction } = require('../../db/pool');
const repo = require('./occurrences.repository');
const eventsRepo = require('./events.repository');
const extensions = require('./occurrence-extensions');
const locations = require('../locations/locations.service');
const time = require('../../lib/time');
const i18n = require('../../lib/i18n');
const noteTr = require('../../lib/note-tr');
const { text, int, lengthErrors } = require('../../lib/input');
const { MIN_PER_DAY } = require('../../lib/format');
const { HttpError, ValidationError } = require('../../lib/errors');

const STATUSES = { draft: 'Entwurf', published: 'Veröffentlicht', cancelled: 'Abgesagt' };
const MODES = { timed: 'mit Uhrzeit', all_day: 'ganztägig', tba: 'Zeit wird noch bekannt gegeben' };

const asList = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]).map(String).filter(Boolean);
const unique = (list) => [...new Set(list)];

/* ---------- Laden ---------- */

/**
 * Ergänzt Termine um Tage und Orte.
 *   o.locationIds          Orte des Termins
 *   s.ownLocationIds       eigene Orte eines Tags oder null
 *   s.locationIds          wirksame Orte des Tags (eigene, sonst die des Termins)
 *   o.allLocationIds       alle verwendeten Orte, ohne Doppelte
 */
async function hydrate(rows) {
  if (!rows.length) return rows;
  const ids = rows.map((o) => o.id);
  const sessions = await repo.sessionsFor(ids);
  const occLocs = await repo.locationIdsFor(ids);
  const sesLocs = await repo.sessionLocationIdsFor(sessions.map((s) => s.id));
  const byOcc = new Map(rows.map((o) => [o.id, Object.assign(o, { sessions: [], locationIds: [] })]));
  for (const r of occLocs) byOcc.get(r.occurrence_id).locationIds.push(r.location_id);
  const own = new Map();
  for (const r of sesLocs) (own.get(r.session_id) || own.set(r.session_id, []).get(r.session_id)).push(r.location_id);
  for (const s of sessions) {
    const o = byOcc.get(s.occurrence_id);
    s.ownLocationIds = own.get(s.id) || null;
    s.locationIds = s.ownLocationIds || o.locationIds;
    o.sessions.push(s);
  }
  for (const o of rows) o.allLocationIds = unique([...o.locationIds, ...o.sessions.flatMap((s) => s.locationIds)]);
  return rows;
}

async function getOr404(id) {
  const o = await repo.findById(id);
  if (!o) throw new HttpError(404, 'Termin nicht gefunden');
  return (await hydrate([o]))[0];
}

async function getEventOr404(id) {
  const e = await eventsRepo.findById(id);
  if (!e) throw new HttpError(404, 'Veranstaltung nicht gefunden');
  return e;
}

/* ---------- Eingaben ---------- */

/** Rohdaten der Tage aus dem Formular: s<i>_date, s<i>_mode, … in der Reihenfolge der Indizes */
function sessionRows(body) {
  return Object.keys(body)
    .map((k) => /^s(\d+)_date$/.exec(k))
    .filter(Boolean)
    .map((m) => Number(m[1]))
    .sort((a, b) => a - b)
    .map((i) => ({
      index: i,
      id: text(body[`s${i}_id`]) || '',
      date: text(body[`s${i}_date`]) || '',
      mode: text(body[`s${i}_mode`]) || 'timed',
      start: text(body[`s${i}_start`]) || '',
      end: text(body[`s${i}_end`]) || '',
      note: text(body[`s${i}_note`]) || '',
      note_tr: Object.fromEntries(i18n.others().map((l) => [l, text(body[`s${i}_note_${l}`]) || ''])),
      own: body[`s${i}_own`] === '1',
      locations: asList(body[`s${i}_locations`]),
    }));
}

/** Gespeicherte Tage → Rohdaten fürs Formular */
const sessionRowsOf = (o) => o.sessions.map((s, i) => ({
  index: i, id: s.id, date: s.session_date, mode: s.time_mode, start: s.start_time || '', end: s.end_time || '',
  note: s.note || '', note_tr: noteTr.parse(s.note_tr), own: !!s.ownLocationIds, locations: s.ownLocationIds || [],
}));

/** Orte prüfen: müssen existieren und aktiv sein; bereits verwendete dürfen bleiben. */
function checkLocations(ids, tree, current) {
  return ids.every((id) => {
    const n = tree.byId.get(id);
    return n && (n.is_active || current.has(id));
  });
}

function readSessions(body, { tree, current, existingIds }) {
  const errors = {};
  const sessions = [];
  for (const r of sessionRows(body)) {
    const blank = !r.date && !r.start && !r.end && !r.note && !r.own;
    if (blank) continue; // leere Zeile (z. B. vorbefüllt, aber nicht gebraucht)
    const key = `s${r.index}`;
    const s = {
      id: existingIds.has(r.id) ? r.id : crypto.randomUUID(),
      session_date: time.parseDate(r.date),
      time_mode: MODES[r.mode] ? r.mode : 'timed',
      start_time: null,
      end_time: null,
      note: r.note || null,
      note_tr: null,
      locationIds: r.own ? unique(r.locations) : null,
    };
    // Übersetzungen des Titels des Tages (nur mit deutschem Text)
    const ntr = noteTr.read(Object.fromEntries(Object.entries(r.note_tr || {}).map(([l, v]) => [`n_${l}`, v])), (l) => `n_${l}`, { base: s.note });
    s.note_tr = ntr.json;
    if (ntr.error) errors[key] = errors[key] || ntr.error;
    if (!s.session_date) errors[key] = 'Bitte ein gültiges Datum angeben.';
    if (s.time_mode === 'timed') {
      s.start_time = time.parseTime(r.start);
      s.end_time = r.end ? time.parseTime(r.end) : null;
      if (!s.start_time) errors[key] = errors[key] || 'Bitte eine Beginnzeit wie 09:00 angeben oder „ganztägig“ bzw. „Zeit folgt“ wählen.';
      else if (r.end && !s.end_time) errors[key] = errors[key] || 'Bitte eine Endzeit wie 16:00 angeben.';
      // Ende vor Beginn: endet am Folgetag (z. B. 20:00–05:00); gleich ist kein Zeitraum
      else if (s.end_time && s.end_time === s.start_time) errors[key] = errors[key] || 'Beginn und Ende sind gleich. Für ein Ende am Folgetag eine frühere Endzeit angeben, z. B. 20:00–05:00.';
    }
    if (s.note && s.note.length > 500) errors[key] = errors[key] || 'Notiz: höchstens 500 Zeichen.';
    if (s.locationIds) {
      if (!s.locationIds.length) errors[key] = errors[key] || 'Bitte mindestens einen Ort wählen oder „eigener Ort“ abwählen.';
      else if (!checkLocations(s.locationIds, tree, current)) errors[key] = errors[key] || 'Einer der Orte ist nicht (mehr) wählbar.';
    }
    sessions.push(s);
  }
  if (!sessions.length && !Object.keys(errors).length) errors.sessions = 'Bitte mindestens einen Tag angeben.';
  // Chronologisch: Datum, dann Beginn (ganztägig und „Zeit folgt“ zuerst)
  sessions.sort((a, b) => (a.session_date || '').localeCompare(b.session_date || '') || (a.start_time || '').localeCompare(b.start_time || ''));
  return { sessions, errors };
}

/** Abgeleitete Spalten: erster/letzter Tag und Beginn/Ende in UTC */
function derived(sessions, tz) {
  if (!sessions.length) return { first_date: null, last_date: null, starts_at: null, ends_at: null };
  const startOf = (s) => time.localToUtc(s.session_date, s.time_mode === 'timed' ? s.start_time : null, tz);
  const endOf = (s) => (s.time_mode === 'timed'
    ? time.localToUtc(time.sessionEndDate(s), s.end_time || s.start_time, tz)
    : time.localToUtc(time.addDays(s.session_date, 1), null, tz)); // ganztägig/offen: bis Tagesende
  const dates = sessions.flatMap((s) => [s.session_date, time.sessionEndDate(s)]).sort();
  return {
    first_date: dates[0],
    last_date: dates[dates.length - 1],
    starts_at: new Date(Math.min(...sessions.map((s) => startOf(s).getTime()))),
    ends_at: new Date(Math.max(...sessions.map((s) => endOf(s).getTime()))),
  };
}

function isValidTimezone(tz) {
  try {
    new Intl.DateTimeFormat('de-AT', { timeZone: tz });
    return true;
  } catch (err) {
    return false;
  }
}

/** Zeitzone aus dem ersten Ort mit Angabe (Termin, sonst Tage), sonst Einstellung der Instanz */
function timezoneFromLocations(ids, tree) {
  for (const id of ids) {
    const n = tree.byId.get(id);
    if (n && n.effective.timezone.source !== 'instance') return n.effective.timezone.value;
  }
  return config.timezone;
}

async function readInput(body, { occurrence = null, tree }) {
  const errors = {};
  const v = {};
  const current = new Set(occurrence ? occurrence.allLocationIds : []);
  const existingIds = new Set(occurrence ? occurrence.sessions.map((s) => s.id) : []);

  // Status ändert sich nur über changeStatus (Knöpfe in der Seitenleiste)
  v.status = occurrence ? occurrence.status : 'draft';

  const locationIds = unique(asList(body.locations));
  if (!checkLocations(locationIds, tree, current)) errors.locations = 'Einer der Orte ist nicht (mehr) wählbar.';

  const ses = readSessions(body, { tree, current, existingIds });
  Object.assign(errors, ses.errors);

  v.timezone = text(body.timezone);
  if (v.timezone && !isValidTimezone(v.timezone)) errors.timezone = 'Unbekannte Zeitzone. Beispiel: Europe/Vienna';
  if (!v.timezone) v.timezone = timezoneFromLocations([...locationIds, ...ses.sessions.flatMap((s) => s.locationIds || [])], tree);

  const cap = int(body.capacity, { min: 1, max: 1000000 });
  if (cap.error) errors.capacity = cap.error;
  v.capacity = cap.value;
  v.waitlist_enabled = body.waitlist_enabled === '1' ? 1 : 0;
  for (const [field, target] of [
    ['registration_opens_before_days', 'registration_opens_before_minutes'],
    ['registration_closes_before_days', 'registration_closes_before_minutes'],
  ]) {
    const r = int(body[field], { min: 0, max: 3650 });
    if (r.error) errors[field] = r.error;
    v[target] = r.value == null ? null : r.value * MIN_PER_DAY;
  }
  const o = v.registration_opens_before_minutes;
  const c = v.registration_closes_before_minutes;
  if (o != null && c != null && o <= c && !errors.registration_opens_before_days)
    errors.registration_opens_before_days = 'Die Anmeldung muss öffnen, bevor sie schließt.';

  v.note = text(body.note);
  Object.assign(errors, lengthErrors(v, { note: 500 }));
  const ntr = noteTr.read(body, (l) => `note_${l}`, { base: v.note });
  v.note_tr = ntr.json;
  if (ntr.error) errors.note = errors.note || ntr.error;
  // Kontakt: leer = von der Veranstaltung
  v.contact_email = text(body.contact_email);
  v.contact_phone = text(body.contact_phone);
  if (v.contact_email && (!require('../../lib/mailer').isAddress(v.contact_email) || v.contact_email.length > 255))
    errors.contact_email = 'Bitte eine einzelne gültige E-Mail-Adresse angeben.';
  if (v.contact_phone && v.contact_phone.length > 50) errors.contact_phone = 'Höchstens 50 Zeichen.';

  if (!errors.timezone) Object.assign(v, derived(ses.sessions.filter((s) => s.session_date), v.timezone));
  return { values: v, sessions: ses.sessions, locationIds, errors };
}

/** Formularwerte. Ohne Termin: Vorgaben der Veranstaltung (werden beim Anlegen kopiert). */
function toForm(o, event = null) {
  const s = (x) => (x == null ? '' : String(x));
  const days = (m) => (m == null ? '' : String(m / MIN_PER_DAY));
  if (o) {
    return {
      status: o.status, timezone: o.timezone, capacity: s(o.capacity), waitlist_enabled: o.waitlist_enabled ? '1' : '',
      registration_opens_before_days: days(o.registration_opens_before_minutes),
      registration_closes_before_days: days(o.registration_closes_before_minutes),
      note: s(o.note), locations: o.locationIds, sessionRows: sessionRowsOf(o),
      contact_email: s(o.contact_email), contact_phone: s(o.contact_phone),
      ...Object.fromEntries(Object.entries(noteTr.parse(o.note_tr)).map(([l, v]) => [`note_${l}`, v])),
    };
  }
  const start = time.parseTime(event.default_start_time);
  const end = time.parseTime(event.default_end_time);
  const n = Math.max(1, event.default_days || 1);
  return {
    status: 'draft', timezone: '', capacity: s(event.default_capacity), waitlist_enabled: event.default_waitlist_enabled ? '1' : '',
    registration_opens_before_days: days(event.default_registration_opens_before_minutes),
    registration_closes_before_days: days(event.default_registration_closes_before_minutes),
    note: '', locations: [],
    // Vorbefüllte Tage ohne Datum; das Formular ergänzt Folgetage, sobald der erste Tag gesetzt ist
    sessionRows: Array.from({ length: n }, (_, i) => ({
      index: i, id: '', date: '', mode: start ? 'timed' : 'tba', start: start || '', end: end || '', note: '', note_tr: {}, own: false, locations: [],
    })),
  };
}

/** Formularwerte nach einem Fehler: Eingaben unverändert zurück */
function echo(body) {
  return { ...body, locations: unique(asList(body.locations)), sessionRows: sessionRows(body) };
}

/* ---------- Speichern ---------- */

async function readAll(body, ctx, entity) {
  const core = await readInput(body, ctx);
  const ext = await extensions.read(body, { entity });
  return { ...core, extValues: ext.values, errors: { ...core.errors, ...ext.errors } };
}

async function create(eventId, body, user) {
  const event = await getEventOr404(eventId);
  const tree = await locations.loadTree();
  const r = await readAll(body, { tree }, { id: null, event_id: event.id, status: null });
  if (Object.keys(r.errors).length) throw new ValidationError(r.errors);
  const id = crypto.randomUUID();
  await withTransaction(async (conn) => {
    await repo.insert(conn, id, event.id, r.values, user.id);
    await repo.replaceLocations(conn, id, r.locationIds);
    await repo.saveSessions(conn, id, r.sessions);
    await extensions.save(conn, id, r.extValues);
  });
  return id;
}

async function update(id, body, user) {
  const occurrence = await getOr404(id);
  const tree = await locations.loadTree();
  const r = await readAll(body, { occurrence, tree }, occurrence);
  if (Object.keys(r.errors).length) throw new ValidationError(r.errors);
  await withTransaction(async (conn) => {
    await repo.update(conn, id, r.values, user.id);
    await repo.replaceLocations(conn, id, r.locationIds);
    await repo.saveSessions(conn, id, r.sessions);
    await extensions.save(conn, id, r.extValues);
  });
}

/** Kopie als Entwurf mit neuem ersten Tag; alle Tage verschieben sich mit. */
async function duplicate(id, body, user) {
  const o = await getOr404(id);
  const start = time.parseDate(body.start_date);
  if (!start) throw new ValidationError({ duplicate: 'Bitte ein gültiges Startdatum für die Kopie angeben.' });
  const shift = o.first_date ? time.daysBetween(o.first_date, start) : 0;
  const sessions = o.sessions.map((s) => ({
    id: crypto.randomUUID(), session_date: time.addDays(s.session_date, shift), time_mode: s.time_mode,
    start_time: s.start_time, end_time: s.end_time, note: s.note, note_tr: noteTr.toJson(s.note_tr), locationIds: s.ownLocationIds,
  }));
  const values = {
    status: 'draft', timezone: o.timezone, capacity: o.capacity, waitlist_enabled: o.waitlist_enabled,
    registration_opens_before_minutes: o.registration_opens_before_minutes,
    registration_closes_before_minutes: o.registration_closes_before_minutes,
    note: o.note, note_tr: noteTr.toJson(o.note_tr), contact_email: o.contact_email, contact_phone: o.contact_phone,
    ...derived(sessions, o.timezone),
  };
  const newId = crypto.randomUUID();
  await withTransaction(async (conn) => {
    await repo.insert(conn, newId, o.event_id, values, user.id);
    await repo.replaceLocations(conn, newId, o.locationIds);
    await repo.saveSessions(conn, newId, sessions);
    await extensions.copy(conn, id, newId);
  });
  return newId;
}

async function changeStatus(id, status, user) {
  const o = await getOr404(id);
  if (!STATUSES[status]) throw new ValidationError({ status: 'Unbekannter Status.' });
  if (status === 'published' && !o.sessions.length) throw new ValidationError({ status: 'Der Termin braucht mindestens einen Tag.' });
  await repo.setStatus(id, status, user.id);
}

async function remove(id) {
  await getOr404(id);
  const blocked = await extensions.deleteErrors(id);
  if (blocked.length) throw new ValidationError({ status: blocked.join(' ') });
  await repo.remove(id);
}

/* ---------- Ausgabe ---------- */

/** Anmeldezeitraum aus Beginn und Fristen */
/**
 * Grundlage für Preise (Modul pricing) aus einem hydrierten Termin: Anzahl Tage, Stunden gesamt
 * (nur wenn alle Tage feste Zeiten mit Ende haben, sonst null) und verwendete Orte.
 */
function priceContext(o) {
  const minutes = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const timed = o.sessions.length && o.sessions.every((s) => s.time_mode === 'timed' && s.start_time && s.end_time);
  const hours = timed
    ? o.sessions.reduce((sum, s) => sum + ((minutes(s.end_time) - minutes(s.start_time) + 1440) % 1440 || 1440), 0) / 60
    : null;
  return {
    parentId: o.event_id,
    firstDate: o.first_date,
    timezone: o.timezone,
    days: new Set(o.sessions.map((s) => s.session_date)).size || null,
    hours,
    locationIds: o.allLocationIds,
  };
}

function registration(o, now = new Date()) {
  const starts = o.starts_at ? new Date(o.starts_at) : null;
  const opensAt = starts && o.registration_opens_before_minutes != null
    ? new Date(starts.getTime() - o.registration_opens_before_minutes * 60000) : null;
  const closesAt = starts ? new Date(starts.getTime() - (o.registration_closes_before_minutes || 0) * 60000) : null;
  let state = 'open';
  if (o.status === 'cancelled') state = 'cancelled';
  else if (o.ends_at && new Date(o.ends_at) < now) state = 'past';
  else if (opensAt && now < opensAt) state = 'not_yet_open';
  else if (closesAt && now >= closesAt) state = 'closed';
  return { opens_at: opensAt, closes_at: closesAt, state, is_open: state === 'open' && o.status === 'published' };
}

/** Hinweise des Termins und Titel der Tage in die Sprache setzen (öffentliche Seiten) */
function localize(list, lang) {
  for (const o of list) {
    o.note = noteTr.pick(o.note, o.note_tr, lang).text;
    for (const s of o.sessions || []) s.note = noteTr.pick(s.note, s.note_tr, lang).text;
  }
  return list;
}

const isPast = (o) => !!o.ends_at && new Date(o.ends_at) < new Date();

/** Standorte (oberste Orte) eines Termins: site = der erste vor Ort (sonst online), sites = alle ohne Doppelte */
function sitesOf(nodes) {
  const seen = new Map();
  for (const n of nodes) {
    const s = locations.siteApi(n);
    if (!seen.has(s.id)) seen.set(s.id, s);
  }
  const sites = [...seen.values()];
  return { site: sites.find((s) => !s.is_online) || sites[0] || null, sites };
}

/** Termin für die API. eventExt: Ausgabe der Veranstaltungs-Erweiterungen (Kategorien, Felder), occExt: der Termin-Erweiterungen. */
function toApi(o, { tree, eventExt = {}, occExt = {}, lang = null }) {
  const loc = (id) => tree.byId.get(id);
  const note = noteTr.pick(o.note, o.note_tr, lang);
  const contactEmail = o.contact_email || o.event_contact_email || null;
  const contactPhone = o.contact_phone || o.event_contact_phone || null;
  return {
    id: o.id,
    event: { id: o.event_id, slug: o.event_slug, title: o.event_title },
    status: o.status,
    cancelled: o.status === 'cancelled',
    timezone: o.timezone,
    starts_at: o.starts_at,
    ends_at: o.ends_at,
    first_date: o.first_date,
    last_date: o.last_date,
    date_text: time.formatDateRange(o.first_date, o.last_date, lang),
    sessions: o.sessions.map((s) => ({
      id: s.id,
      date: s.session_date,
      time_mode: s.time_mode,
      start_time: s.start_time,
      end_time: s.end_time,
      end_date: time.sessionEndDate(s), // Folgetag, wenn der Block über Mitternacht geht
      time_text: time.formatSessionTime(s, lang),
      ...(() => { const n = noteTr.pick(s.note, s.note_tr, lang); return { note: n.text, fallback: n.fallback ? ['note'] : [] }; })(),
      location_ids: s.locationIds, // Details unter locations
    })),
    locations: o.allLocationIds.map(loc).filter(Boolean).map((n) => locations.toApi(n)),
    ...sitesOf(o.allLocationIds.map(loc).filter(Boolean)),
    capacity: o.capacity,
    waitlist_enabled: !!o.waitlist_enabled,
    registration: registration(o),
    note: note.text,
    fallback: note.fallback ? ['note'] : [], // Felder dieses Termins, die mangels Übersetzung auf Deutsch kommen
    // Kontakt: vom Termin, sonst von der Veranstaltung
    contact: contactEmail || contactPhone ? { email: contactEmail, phone: contactPhone } : null,
    ...eventExt,
    ...occExt, // z. B. fields: Werte der Veranstaltung, wo erlaubt vom Termin überschrieben
    updated_at: o.updated_at,
  };
}

module.exports = {
  STATUSES, MODES, extensions, hydrate, getOr404, getEventOr404, toForm, echo,
  create, update, changeStatus, duplicate, remove, registration, priceContext, isPast, toApi, localize,
};
