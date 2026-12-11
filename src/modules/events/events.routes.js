const express = require('express');
const { formatDateRange } = require('../../lib/time');
const multer = require('multer');
const config = require('../../config');
const repo = require('./events.repository');
const service = require('./events.service');
const { asyncHandler, ValidationError } = require('../../lib/errors');
const { richText } = require('../../lib/richtext');
const occRepo = require('./occurrences.repository');
const occService = require('./occurrences.service');
const occRoutes = require('./occurrences.routes');
const locations = require('../locations/locations.service');

/** Kommende öffentliche Termine je Veranstaltung (abgesagte inklusive), nach Beginn */
async function upcomingPublic(eventIds, lang = undefined) {
  if (!eventIds.length) return [];
  const list = await occService.hydrate(await occRepo.list({ eventIds, when: 'upcoming', publicOnly: true }));
  // Öffentliche Abschnitte der Termin-Erweiterungen (z. B. Referent:innen, abweichende Felder), in der Sprache der Seite
  const ext = await occService.extensions.output(list.map((o) => o.id), { publicOnly: true, lang });
  for (const o of list) o.sections = occService.extensions.publicSections(ext[o.id]);
  return occService.localize(list, lang);
}

/** Erster nicht abgesagter kommender Termin je Veranstaltung */
function nextByEvent(occurrences) {
  const out = {};
  for (const o of occurrences) if (o.status !== 'cancelled' && !out[o.event_id]) out[o.event_id] = o;
  return out;
}

/** Eingaben nach einem Fehler zurück ins Formular; Editor-HTML nur bereinigt. */
const echo = (body) => ({ ...body, summary: richText(body.summary) || '', description: richText(body.description) || '' });

const NOTICES = {
  created: 'Veranstaltung angelegt.',
  saved: 'Änderungen gespeichert.',
  status: 'Status geändert.',
  imgadded: 'Bild hinzugefügt.',
  imgsaved: 'Bild gespeichert.',
  imgremoved: 'Bild entfernt.',
  filesaved: 'Angaben an der Datei gespeichert. Sie gelten überall, wo die Datei verwendet wird.',
  occdeleted: 'Termin gelöscht.',
  copied: 'Kopie als Entwurf angelegt. Sie hat noch keine Termine. Bitte Titel, Adresse und Inhalte anpassen; die Übersetzungen sind unverändert übernommen.',
};

// defParamCharset: Dateinamen mit Umlauten kommen sonst als Latin-1 an („Ãbersicht.jpg“)
const upload = multer({ storage: multer.memoryStorage(), defParamCharset: 'utf8', limits: { fileSize: config.maxUploadBytes, files: 1 } });
/** Upload-Fehler (z. B. zu groß) als Eingabefehler weiterreichen statt als 500. */
const uploadImage = (req, res, next) =>
  upload.single('image')(req, res, (err) => {
    if (err) {
      req.uploadError = err.code === 'LIMIT_FILE_SIZE'
        ? `Die Datei ist größer als ${Math.round(config.maxUploadBytes / 1024 / 1024)} MB.`
        : 'Der Upload ist fehlgeschlagen.';
    }
    next();
  });

/** Zeigt die Bearbeiten-Seite, optional mit Fehlern und den eingegebenen Werten. */
async function renderEdit(req, res, { errors = {}, form = null, status = 200 } = {}) {
  const event = await service.getOr404(req.params.id);
  const stored = (await service.tr.allFor([event.id]))[event.id];
  res.status(status).render('events/admin/form', {
    title: event.title,
    event,
    form: form || service.toForm(event),
    // Sprach-Reiter: Werte je Sprache und Stand (vollständig, teilweise, fehlt)
    trForm: service.tr.form(stored, form ? req.body : null),
    trStatus: service.tr.status(event, stored),
    errors,
    images: await service.listImages(event.id),
    sections: await service.extensions.formSections(event, form),
    notice: NOTICES[req.query.notice] || null,
    occurrences: await occService.hydrate(await occRepo.list({ eventIds: [event.id] })),
    occStatuses: occService.STATUSES,
    tree: await locations.loadTree(),
  });
}

/** Formular für eine neue Veranstaltung, optional mit Fehlern. */
async function renderNew(res, { errors = {}, form = null, status = 200 } = {}) {
  res.status(status).render('events/admin/form', {
    title: 'Neue Veranstaltung', event: null, form: form || {}, errors, images: [], notice: null,
    trForm: service.tr.form(null, form), trStatus: null,
    sections: await service.extensions.formSections(null, form),
  });
}

/** Führt eine Aktion aus; bei Eingabefehlern wird die Bearbeiten-Seite mit Meldung gezeigt. */
const action = (fn, notice) => asyncHandler(async (req, res) => {
  try {
    await fn(req);
  } catch (err) {
    if (err instanceof ValidationError) return renderEdit(req, res, { errors: err.errors, status: 422 });
    throw err;
  }
  res.redirect(`/admin/events/${req.params.id}?notice=${notice}`);
});

/* ---------- Verwaltung ---------- */

const admin = express.Router();

admin.get('/', asyncHandler(async (req, res) => {
  const status = service.STATUSES.includes(req.query.status) ? req.query.status : null;
  const events = await repo.list({ status });
  const covers = await service.coversFor(events.map((e) => e.id));
  const ext = await service.extensions.output(events.map((e) => e.id), { publicOnly: false });
  const trs = await service.tr.allFor(events.map((e) => e.id));
  res.render('events/admin/list', {
    title: 'Veranstaltungen',
    events: events.map((e) => ({ ...e, cover: covers[e.id] || null, badges: service.extensions.listBadges(ext[e.id]), langs: service.tr.status(e, trs[e.id]) })),
    counts: await repo.countByStatus(),
    status,
    notice: NOTICES[req.query.notice] || null,
  });
}));

admin.get('/new', asyncHandler((req, res) => renderNew(res)));

admin.post('/', asyncHandler(async (req, res) => {
  try {
    const id = await service.create(req.body, req.user);
    res.redirect(`/admin/events/${id}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderNew(res, { errors: err.errors, form: { ...req.body, ...echo(req.body) }, status: 422 });
  }
}));

admin.get('/:id', asyncHandler((req, res) => renderEdit(req, res)));

admin.post('/:id', asyncHandler(async (req, res) => {
  try {
    await service.update(req.params.id, req.body, req.user);
  } catch (err) {
    if (err instanceof ValidationError) return renderEdit(req, res, { errors: err.errors, form: echo(req.body), status: 422 });
    throw err;
  }
  res.redirect(`/admin/events/${req.params.id}?notice=saved`);
}));

admin.post('/:id/duplicate', asyncHandler(async (req, res) => {
  const newId = await service.duplicate(req.params.id, req.user);
  res.redirect(`/admin/events/${newId}?notice=copied`);
}));

admin.post('/:id/status', action((req) => service.changeStatus(req.params.id, req.body.status, req.user), 'status'));

admin.post('/:id/images', uploadImage, action((req) => {
  if (req.uploadError) throw new ValidationError({ upload: req.uploadError });
  return service.addImage(req.params.id, req.file, req.body, req.user);
}, 'imgadded'));

admin.post('/:id/images/:imageId', action(
  (req) => service.updateImage(req.params.id, req.params.imageId, req.body, req.user), 'imgsaved'));

admin.post('/:id/images/:imageId/delete', action(
  (req) => service.removeImage(req.params.id, req.params.imageId, req.user), 'imgremoved'));

admin.post('/:id/files/:fileId', action(
  (req) => service.updateFileMeta(req.params.id, req.params.fileId, req.body, req.user), 'filesaved'));

/* ---------- Öffentliche Ausgabe ---------- */

const pub = express.Router();

/** Liste über Filter der Erweiterungen einschränken, z. B. ?category=technik,vertrieb */
async function filtered(events, query) {
  const ids = await service.extensions.filterIds(query);
  return ids ? events.filter((e) => ids.has(e.id)) : events;
}

pub.get('/', asyncHandler(async (req, res) => {
  const events = await filtered(await repo.listPublished(), req.query);
  const ids = events.map((e) => e.id);
  const covers = await service.coversFor(ids);
  const ext = await service.extensions.output(ids, { publicOnly: true, lang: req.lang });
  const trs = await service.tr.forLang(ids, req.lang);
  const next = nextByEvent(await upcomingPublic(ids, req.lang));
  res.render('events/public/list', {
    title: res.locals.t('site.title'),
    intro: (await require('../../lib/public-config').texts(req.lang)).list_intro || null,
    events: events.map((e) => ({ ...e, ...service.tr.apply(e, trs[e.id]).values, cover: covers[e.id] || null, badges: service.extensions.listBadges(ext[e.id]), next: next[e.id] || null })),
  });
}));

pub.get('/:slug', asyncHandler(async (req, res, next) => {
  const event = await repo.findPublishedBySlug(req.params.slug);
  if (!event) return next();
  const ext = (await service.extensions.output([event.id], { publicOnly: true, lang: req.lang }))[event.id];
  Object.assign(event, service.tr.apply(event, (await service.tr.forLang([event.id], req.lang))[event.id]).values);
  res.render('events/public/show', {
    title: event.title, event, images: await service.listImages(event.id),
    sections: service.extensions.publicSections(ext),
    occurrences: await upcomingPublic([event.id], req.lang),
    tree: await locations.loadTree(req.lang),
  });
}));

/* ---------- JSON-API (nur veröffentlichte Veranstaltungen) ---------- */

const api = express.Router();

// Sprache: ?lang=en (nur aktive Sprachen); fehlende Übersetzungen kommen auf Deutsch und stehen in fallback
api.get('/', asyncHandler(async (req, res) => {
  const events = await filtered(await repo.listPublished(), req.query);
  const ids = events.map((e) => e.id);
  const ext = await service.extensions.output(ids, { publicOnly: true, lang: req.lang });
  const trs = await service.tr.forLang(ids, req.lang);
  const next = nextByEvent(await upcomingPublic(ids));
  const out = [];
  for (const e of events) {
    const n = next[e.id];
    out.push({
      ...service.toApi(e, await service.listImages(e.id), ext[e.id], { lang: req.lang, trRow: trs[e.id] }),
      next_occurrence: n
        ? { id: n.id, starts_at: n.starts_at, first_date: n.first_date, last_date: n.last_date, date_text: formatDateRange(n.first_date, n.last_date, req.lang) }
        : null,
    });
  }
  res.json({ data: out });
}));

api.get('/:slug', asyncHandler(async (req, res) => {
  const event = await repo.findPublishedBySlug(req.params.slug);
  if (!event) return res.status(404).json({ error: 'not_found' });
  const ext = (await service.extensions.output([event.id], { publicOnly: true, lang: req.lang }))[event.id];
  const list = await occRepo.list({ eventIds: [event.id], when: 'upcoming', publicOnly: true });
  const occurrences = await occRoutes.apiList(list, await locations.loadTree(req.lang), req.lang);
  const trRow = (await service.tr.forLang([event.id], req.lang))[event.id];
  res.json({ data: { ...service.toApi(event, await service.listImages(event.id), ext, { lang: req.lang, trRow }), occurrences } });
}));

module.exports = { admin, pub, api };
