const express = require('express');
const config = require('../../config');
const repo = require('./occurrences.repository');
const service = require('./occurrences.service');
const eventExtensions = require('./extensions');
const locations = require('../locations/locations.service');
const time = require('../../lib/time');
const { asyncHandler, ValidationError, HttpError } = require('../../lib/errors');

const NOTICES = {
  created: 'Termin angelegt.',
  saved: 'Änderungen gespeichert.',
  duplicated: 'Kopie als Entwurf angelegt. Bitte prüfen und veröffentlichen.',
  deleted: 'Termin gelöscht.',
  status: 'Status geändert.',
  cancelled: 'Termin abgesagt.',
  cancelled_bookings: 'Termin abgesagt, offene Buchungen storniert.',
};

const WHEN = { upcoming: 'Kommend', past: 'Vergangen', all: 'Alle' };

/**
 * Filter aus der Abfrage, gemeinsam für Verwaltung und API:
 *   when, from, to, status, location (inkl. Unterorte), event (ID), category (über die Erweiterungen der Veranstaltungen)
 */
async function filters(query, tree, { defaultWhen = 'upcoming' } = {}) {
  const f = {};
  f.when = WHEN[query.when] ? (query.when === 'all' ? null : query.when) : defaultWhen;
  f.from = time.parseDate(query.from);
  f.to = time.parseDate(query.to);
  if (f.from || f.to) f.when = null; // ausdrücklicher Zeitraum geht vor
  if (service.STATUSES[query.status]) f.status = query.status;
  if (query.location) {
    const n = tree.byId.get(String(query.location));
    f.locationIds = n ? [n.id, ...locations.descendantIds(n)] : [];
  }
  if (query.city) {
    // Standort-Filter: Stadt des obersten Orts, mehrere mit Komma
    const ids = locations.idsInCities(tree, String(query.city).split(','));
    f.locationIds = f.locationIds ? f.locationIds.filter((id) => ids.includes(id)) : ids;
  }
  const eventFilter = await eventExtensions.filterIds(query);
  if (eventFilter) f.eventIds = [...eventFilter];
  if (query.event) f.eventIds = f.eventIds ? f.eventIds.filter((id) => id === query.event) : [String(query.event)];
  return f;
}

/** Auswahlliste der Orte: eingerückt, aktive plus die bereits verwendeten */
function locationOptions(tree, current = []) {
  return tree.flat
    .filter((n) => n.is_active || current.includes(n.id))
    .map((n) => ({ value: n.id, label: `${' '.repeat(n.depth)}${n.name} (${n.type_label})${n.is_active ? '' : ' – deaktiviert'}` }));
}

/** Hinweise ohne Fehler: Plätze über dem Richtwert eines Raums, Veranstaltung nicht veröffentlicht */
function warningsFor(o, event, tree) {
  const out = [];
  if (o.capacity) {
    for (const id of o.allLocationIds) {
      const n = tree.byId.get(id);
      if (n && n.capacity && n.capacity < o.capacity)
        out.push(`${n.name} hat ${n.capacity} Plätze als Richtwert, der Termin ${o.capacity}.`);
    }
  }
  if (o.status === 'published' && event.status !== 'published')
    out.push('Die Veranstaltung ist nicht veröffentlicht. Der Termin ist öffentlich erst sichtbar, wenn sie es ist.');
  return out;
}

/* ---------- Verwaltung ---------- */

const admin = express.Router();

admin.get('/', asyncHandler(async (req, res) => {
  const tree = await locations.loadTree();
  const f = await filters(req.query, tree);
  const list = await service.hydrate(await repo.list(f));
  const ext = await eventExtensions.output(list.map((o) => o.event_id), { publicOnly: false });
  res.render('occurrences/admin/list', {
    title: 'Termine',
    occurrences: list.map((o) => ({ ...o, badges: eventExtensions.listBadges(ext[o.event_id]) })),
    tree,
    query: req.query,
    when: WHEN[req.query.when] ? req.query.when : 'upcoming',
    WHEN,
    statuses: service.STATUSES,
    locationOptions: locationOptions(tree),
    notice: NOTICES[req.query.notice] || null,
  });
}));

async function renderForm(req, res, { occurrence = null, event, form, errors = {}, status = 200 }) {
  const tree = await locations.loadTree();
  const entity = occurrence || { id: null, event_id: event.id, status: null };
  const current = occurrence ? occurrence.allLocationIds : [];
  res.status(status).render('occurrences/admin/form', {
    title: occurrence ? `Termin ${time.formatDateRange(occurrence.first_date, occurrence.last_date)}` : 'Neuer Termin',
    occurrence, event, form, errors, tree,
    statuses: service.STATUSES,
    modes: service.MODES,
    locationOptions: locationOptions(tree, current),
    instanceTimezone: config.timezone,
    warnings: occurrence && status === 200 ? [...warningsFor(occurrence, event, tree), ...(await service.extensions.warnings(occurrence))] : [],
    sections: await service.extensions.formSections(entity, status === 200 ? null : req.body),
    cancelSections: occurrence && ['published', 'cancelled'].includes(occurrence.status) ? await service.extensions.cancelSections(occurrence, req.user) : [],
    notice: NOTICES[req.query.notice] || null,
  });
}

admin.get('/new', asyncHandler(async (req, res) => {
  const event = await service.getEventOr404(String(req.query.event || ''));
  const form = service.toForm(null, event);
  // Aus dem Kalender: erster Tag vorgegeben, Folgetage daran anschließend
  const date = time.parseDate(req.query.date);
  if (date) form.sessionRows.forEach((r, i) => { r.date = time.addDays(date, i); });
  await renderForm(req, res, { event, form });
}));

admin.post('/', asyncHandler(async (req, res) => {
  const event = await service.getEventOr404(String(req.body.event_id || ''));
  try {
    const id = await service.create(event.id, req.body, req.user);
    res.redirect(`/admin/occurrences/${id}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(req, res, { event, form: service.echo(req.body), errors: err.errors, status: 422 });
  }
}));

admin.get('/:id', asyncHandler(async (req, res) => {
  const occurrence = await service.getOr404(req.params.id);
  const event = await service.getEventOr404(occurrence.event_id);
  await renderForm(req, res, { occurrence, event, form: service.toForm(occurrence) });
}));

admin.post('/:id', asyncHandler(async (req, res) => {
  try {
    await service.update(req.params.id, req.body, req.user);
    res.redirect(`/admin/occurrences/${req.params.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const occurrence = await service.getOr404(req.params.id);
    const event = await service.getEventOr404(occurrence.event_id);
    await renderForm(req, res, { occurrence, event, form: service.echo(req.body), errors: err.errors, status: 422 });
  }
}));

/** Fehler bei Aktionen in der Seitenleiste: Seite mit gespeicherten Werten und Meldung */
async function sideError(req, res, err) {
  if (!(err instanceof ValidationError)) throw err;
  const occurrence = await service.getOr404(req.params.id);
  const event = await service.getEventOr404(occurrence.event_id);
  await renderForm(req, res, { occurrence, event, form: service.toForm(occurrence), errors: err.errors, status: 422 });
}

admin.post('/:id/status', asyncHandler(async (req, res) => {
  try {
    const status = String(req.body.status || '');
    await service.changeStatus(req.params.id, status, req.user);
    // Erst absagen, dann aufräumen: So kommen währenddessen keine neuen Buchungen dazu
    const problems = status === 'cancelled' ? await service.extensions.onCancelled(req.params.id, req.body, req.user) : [];
    if (problems.length) throw new ValidationError({ status: `Der Termin ist abgesagt. ${problems.join(' ')}` });
    res.redirect(`/admin/occurrences/${req.params.id}?notice=${status !== 'cancelled' ? 'status' : req.body.cancel_bookings === '1' ? 'cancelled_bookings' : 'cancelled'}`);
  } catch (err) {
    await sideError(req, res, err);
  }
}));

admin.post('/:id/duplicate', asyncHandler(async (req, res) => {
  try {
    const id = await service.duplicate(req.params.id, req.body, req.user);
    res.redirect(`/admin/occurrences/${id}?notice=duplicated`);
  } catch (err) {
    await sideError(req, res, err);
  }
}));

admin.post('/:id/delete', asyncHandler(async (req, res) => {
  const occurrence = await service.getOr404(req.params.id);
  try {
    await service.remove(req.params.id);
    res.redirect(`/admin/events/${occurrence.event_id}?notice=occdeleted`);
  } catch (err) {
    await sideError(req, res, err);
  }
}));

/* ---------- JSON-API: veröffentlichte (und abgesagte) Termine veröffentlichter Veranstaltungen ---------- */

const api = express.Router();

/** Termine samt Erweiterungen der Veranstaltung (Kategorien, Felder) und des Termins für die API */
async function apiList(list, tree, lang = 'de') {
  await service.hydrate(list);
  const eventIds = [...new Set(list.map((o) => o.event_id))];
  const eventExt = await eventExtensions.output(eventIds, { publicOnly: true, lang });
  const occExt = await service.extensions.output(list.map((o) => o.id), { publicOnly: true, lang });
  // Titel der Veranstaltung in der Sprache der Anfrage (sonst Deutsch)
  const trs = await require('./events.service').tr.forLang(eventIds, lang);
  for (const o of list) if (trs[o.event_id] && trs[o.event_id].title) o.event_title = trs[o.event_id].title;
  return list.map((o) => service.toApi(o, { tree, eventExt: eventExt[o.event_id], occExt: occExt[o.id], lang }));
}

api.get('/', asyncHandler(async (req, res) => {
  const tree = await locations.loadTree(req.lang);
  const f = await filters(req.query, tree);
  delete f.status; // öffentlich: immer veröffentlichte und abgesagte
  res.json({ data: await apiList(await repo.list({ ...f, publicOnly: true }), tree, req.lang) });
}));

api.get('/:id', asyncHandler(async (req, res) => {
  const tree = await locations.loadTree(req.lang);
  const o = await repo.findById(req.params.id);
  const visible = o && ['published', 'cancelled'].includes(o.status) && o.event_status === 'published';
  if (!visible) throw new HttpError(404, 'not_found');
  res.json({ data: (await apiList([o], tree, req.lang))[0] });
}));

module.exports = { admin, api, apiList };
