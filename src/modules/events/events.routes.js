const express = require('express');
const multer = require('multer');
const config = require('../../config');
const repo = require('./events.repository');
const service = require('./events.service');
const { asyncHandler, ValidationError } = require('../../lib/errors');
const { richText } = require('../../lib/richtext');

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
  res.status(status).render('events/admin/form', {
    title: event.title,
    event,
    form: form || service.toForm(event),
    errors,
    images: await service.listImages(event.id),
    sections: await service.extensions.formSections(event, form),
    notice: NOTICES[req.query.notice] || null,
  });
}

/** Formular für eine neue Veranstaltung, optional mit Fehlern. */
async function renderNew(res, { errors = {}, form = null, status = 200 } = {}) {
  res.status(status).render('events/admin/form', {
    title: 'Neue Veranstaltung', event: null, form: form || {}, errors, images: [], notice: null,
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
  res.render('events/admin/list', {
    title: 'Veranstaltungen',
    events: events.map((e) => ({ ...e, cover: covers[e.id] || null, badges: service.extensions.listBadges(ext[e.id]) })),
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
    await renderNew(res, { errors: err.errors, form: echo(req.body), status: 422 });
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
  const covers = await service.coversFor(events.map((e) => e.id));
  const ext = await service.extensions.output(events.map((e) => e.id), { publicOnly: true });
  res.render('events/public/list', {
    title: 'Veranstaltungen',
    events: events.map((e) => ({ ...e, cover: covers[e.id] || null, badges: service.extensions.listBadges(ext[e.id]) })),
  });
}));

pub.get('/:slug', asyncHandler(async (req, res, next) => {
  const event = await repo.findPublishedBySlug(req.params.slug);
  if (!event) return next();
  const ext = (await service.extensions.output([event.id], { publicOnly: true }))[event.id];
  res.render('events/public/show', {
    title: event.title, event, images: await service.listImages(event.id),
    sections: service.extensions.publicSections(ext),
  });
}));

/* ---------- JSON-API (nur veröffentlichte Veranstaltungen) ---------- */

const api = express.Router();

api.get('/', asyncHandler(async (req, res) => {
  const events = await filtered(await repo.listPublished(), req.query);
  const ext = await service.extensions.output(events.map((e) => e.id), { publicOnly: true });
  const out = [];
  for (const e of events) out.push(service.toApi(e, await service.listImages(e.id), ext[e.id]));
  res.json({ data: out });
}));

api.get('/:slug', asyncHandler(async (req, res) => {
  const event = await repo.findPublishedBySlug(req.params.slug);
  if (!event) return res.status(404).json({ error: 'not_found' });
  const ext = (await service.extensions.output([event.id], { publicOnly: true }))[event.id];
  res.json({ data: service.toApi(event, await service.listImages(event.id), ext) });
}));

module.exports = { admin, pub, api };
