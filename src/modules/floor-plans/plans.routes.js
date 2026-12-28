const express = require('express');
const multer = require('multer');
const config = require('../../config');
const files = require('../files');
const service = require('./plans.service');
const links = require('./links.service');
const measures = require('./measures.service');
const locations = require('../locations/locations.service');
const locationsRepo = require('../locations/locations.repository');
const { asyncHandler, ValidationError } = require('../../lib/errors');

const upload = multer({ storage: multer.memoryStorage(), defParamCharset: 'utf8', limits: { fileSize: config.maxUploadBytes, files: 1 } });
const uploadPlan = (req, res, next) => upload.single('image')(req, res, (err) => {
  if (err) req.uploadError = err.code === 'LIMIT_FILE_SIZE' ? `Die Datei ist größer als ${Math.round(config.maxUploadBytes / 1024 / 1024)} MB.` : 'Der Upload ist fehlgeschlagen.';
  req.body = req.body || {};
  next();
});

const NOTICES = {
  created: 'Plan angelegt. Zeichnen Sie jetzt die Räume ein.', saved: 'Gespeichert.', deleted: 'Plan gelöscht. Die Orte sind noch da.',
  replaced: 'Bild ausgetauscht. Die eingezeichneten Flächen sind geblieben.',
  replaced_size: 'Bild ausgetauscht. Es hat andere Maße als das bisherige: Bitte prüfen Sie, ob die Flächen noch passen.',
};
const admin = express.Router();

async function renderList(req, res, { form = {}, errors = {}, status = 200 } = {}) {
  const tree = await locations.loadTree();
  res.status(status).render('floor-plans/list', {
    title: 'Raumpläne', form, errors, notice: NOTICES[req.query.notice] || null,
    plans: (await service.list()).map((p) => ({ ...p, node: tree.byId.get(p.location_id) })),
    locationOptions: tree.flat.filter((n) => n.is_active && !n.is_online).map((n) => ({ value: n.id, label: `${' '.repeat(n.depth)}${n.name} (${n.type_label})` })),
  });
}

admin.get('/', asyncHandler((req, res) => renderList(req, res, { form: { location_id: req.query.location || '' } })));

admin.post('/', uploadPlan, asyncHandler(async (req, res) => {
  try {
    if (req.uploadError) throw new ValidationError({ upload: req.uploadError });
    const id = await service.create(req.body, req.file, req.user);
    res.redirect(303, `/admin/floor-plans/${id}/edit?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderList(req, res, { form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.get('/:id', asyncHandler(async (req, res) => {
  const d = await service.load(req.params.id);
  res.render('floor-plans/show', { title: d.plan.name, ...d, data: service.clientData(d), notice: null });
}));

async function renderEdit(req, res, { errors = {}, status = 200 } = {}) {
  const d = await service.load(req.params.id);
  const types = (await locationsRepo.listTypes()).filter((t) => t.is_active && !t.is_online);
  res.status(status).render('floor-plans/edit', { title: `${d.plan.name} bearbeiten`, ...d, data: service.clientData(d), types, errors, notice: NOTICES[req.query.notice] || null });
}

admin.get('/:id/edit', asyncHandler(async (req, res) => {
  if (!res.locals.can('locations', 'write')) return res.redirect(`/admin/floor-plans/${req.params.id}`);
  await renderEdit(req, res);
}));

/** Bild des Plans. SVG ist beim Hochladen bereinigt; der Header verhindert zusätzlich Skripte beim direkten Öffnen. */
admin.get('/:id/image', asyncHandler(async (req, res) => {
  const plan = await service.getOr404(req.params.id);
  res.set('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'");
  await files.sendFile(res, plan.file_id);
}));

const action = (run, target) => asyncHandler(async (req, res) => {
  try {
    if (req.uploadError) throw new ValidationError({ upload: req.uploadError });
    res.redirect(303, target(req, await run(req)));
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderEdit(req, res, { errors: err.errors, status: 422 });
  }
});
const edit = (req, notice) => `/admin/floor-plans/${req.params.id}/edit?notice=${notice}`;

admin.post('/:id', action((req) => service.rename(req.params.id, req.body, req.user), (req) => edit(req, 'saved')));
admin.post('/:id/image', uploadPlan, action((req) => service.replaceImage(req.params.id, req.file, req.user), (req, changed) => edit(req, changed ? 'replaced_size' : 'replaced')));
admin.post('/:id/delete', action((req) => service.remove(req.params.id), () => '/admin/floor-plans?notice=deleted'));

/* Flächen: der Editor spricht JSON und bekommt immer den neuen Stand */
const json = (run) => asyncHandler(async (req, res) => {
  try {
    const areaId = await run(req);
    res.json({ area: areaId || null, ...service.clientData(await service.load(req.params.id)) });
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    res.status(422).json({ errors: err.errors });
  }
});
admin.post('/:id/areas', json((req) => service.addArea(req.params.id, req.body, req.user)));
admin.post('/:id/areas/:areaId', json((req) => service.updateArea(req.params.id, req.params.areaId, req.body, req.user)));
admin.post('/:id/areas/:areaId/delete', json((req) => service.removeArea(req.params.id, req.params.areaId, req.user)));

/* Zugänge und Durchgangsräume */
const linkJson = (run) => json(async (req) => { await run(await service.getOr404(req.params.id), req); });
admin.post('/:id/links', linkJson((plan, req) => links.add(plan, req.body, req.user)));
admin.post('/:id/links/:linkId', linkJson((plan, req) => links.place(plan, req.params.linkId, req.body)));
admin.post('/:id/links/:linkId/delete', linkJson((plan, req) => links.remove(req.params.linkId)));
admin.post('/:id/passages', linkJson((plan, req) => links.setPassage(req.body)));

/* Ausmessen: bekannte Längen und Flächen */
admin.post('/:id/measures', linkJson((plan, req) => measures.add(plan, req.body, req.user)));
admin.post('/:id/measures/:measureId/delete', linkJson((plan, req) => measures.remove(plan, req.params.measureId)));

/** Probe: Was fällt weg, wenn diese Orte gemeinsam belegt sind? */
admin.get('/:id/effects', asyncHandler(async (req, res) => {
  res.json(await links.effects(String(req.query.ids || '').split(',').filter(Boolean).slice(0, 200)));
}));

module.exports = { admin };
