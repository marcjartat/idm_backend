// Verwaltung der Raumbuchung (/admin/rooms): Freigaben, Kombinationen, Belegung, Sperren, laute Nachbarn
const express = require('express');
const service = require('./rooms.service');
const occupancy = require('./occupancy.service');
const { asyncHandler, ValidationError } = require('../../lib/errors');

const NOTICES = { released: 'Freigaben gespeichert.', created: 'Kombination angelegt.', saved: 'Änderungen gespeichert.', deleted: 'Kombination gelöscht. Die Räume sind noch da.',
  blocked: 'Räume gesperrt.', block_saved: 'Sperre gespeichert.', unblocked: 'Sperre aufgehoben.', noise: 'Gespeichert.' };
const BASE = '/admin/rooms/combinations';

const admin = express.Router();

async function renderList(req, res, { errors = {}, form = {}, status = 200, released = null, priceErrors = {} } = {}) {
  const [rooms, combinations, noise] = await Promise.all([service.overview(released), service.combinations(), occupancy.noiseList()]);
  const trs = await service.tr.allFor(combinations.map((c) => c.id));
  res.status(status).render('room-booking/list', {
    title: 'Buchbare Räume', rooms, noise, errors, form, priceErrors, notice: NOTICES[req.query.notice] || null,
    combinations: combinations.map((c) => ({ ...c, langs: service.tr.status(c, trs[c.id]) })),
  });
}
admin.get('/', asyncHandler((req, res) => renderList(req, res)));

admin.post('/', asyncHandler(async (req, res) => {
  try {
    await service.setBookable(req.body, req.user);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderList(req, res, { released: req.body, priceErrors: err.errors, status: 422 });
  }
  res.redirect(303, '/admin/rooms?notice=released');
}));

async function renderForm(req, res, { item = null, form, errors = {}, status = 200 }) {
  res.status(status).render('room-booking/form', {
    title: item ? item.name : 'Neue Kombination', item, form, errors, notice: NOTICES[req.query.notice] || null,
    rooms: await service.choices(form.rooms),
    trForm: service.tr.form(item ? await service.tr.of(item.id) : null, form.tr_present === '1' ? form : null),
  });
}

// ?rooms=id,id: Auswahl aus dem Raumplan
admin.get('/combinations/new', asyncHandler((req, res) => renderForm(req, res, { form: { rooms: String(req.query.rooms || '').split(',').filter(Boolean) } })));

admin.post('/combinations', asyncHandler(async (req, res) => {
  try {
    res.redirect(303, `${BASE}/${await service.create(req.body, req.user)}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(req, res, { form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.get('/combinations/:id', asyncHandler(async (req, res) => {
  const item = await service.getOr404(req.params.id);
  await renderForm(req, res, { item, form: service.toForm(item) });
}));

admin.post('/combinations/:id', asyncHandler(async (req, res) => {
  try {
    await service.update(req.params.id, req.body, req.user);
    res.redirect(303, `${BASE}/${req.params.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(req, res, { item: await service.getOr404(req.params.id), form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.post('/combinations/:id/delete', asyncHandler(async (req, res) => {
  try {
    await service.remove(req.params.id);
    res.redirect(303, '/admin/rooms?notice=deleted');
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const item = await service.getOr404(req.params.id);
    await renderForm(req, res, { item, form: service.toForm(item), errors: err.errors, status: 422 });
  }
}));

/* ---------- Laute Nachbarräume ---------- */

admin.post('/noise', asyncHandler(async (req, res) => {
  try {
    await occupancy.addNoise(req.body);
    res.redirect(303, '/admin/rooms?notice=noise#laut');
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderList(req, res, { errors: err.errors, form: req.body, status: 422 });
  }
}));

admin.post('/noise/delete', asyncHandler(async (req, res) => {
  await occupancy.removeNoise(req.body);
  res.redirect(303, '/admin/rooms?notice=noise#laut');
}));

/* ---------- Belegung und Sperren ---------- */

admin.get('/occupancy', asyncHandler(async (req, res) => {
  res.render('room-booking/occupancy', { title: 'Belegung', o: await occupancy.overview(req.query), notice: NOTICES[req.query.notice] || null });
}));

/** Stand eines Tags für die Farben im Raumplan */
admin.get('/occupancy.json', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await occupancy.dayForPlan(req.query.datum));
}));

async function renderBlock(res, { item = null, form, errors = {}, status = 200 }) {
  res.status(status).render('room-booking/block', { title: item ? `Sperre: ${item.reason}` : 'Räume sperren', item, form, errors, rooms: await service.choices(form.rooms) });
}

admin.get('/occupancy/blocks/new', asyncHandler((req, res) => renderBlock(res, { form: { first_date: String(req.query.datum || ''), rooms: String(req.query.rooms || '').split(',').filter(Boolean) } })));

const saveBlock = (notice) => asyncHandler(async (req, res) => {
  try {
    const id = await occupancy.saveBlock(req.params.id || null, req.body, req.user);
    res.redirect(303, `/admin/rooms/occupancy?datum=${(await occupancy.blockOr404(id)).first_date}&notice=${notice}`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderBlock(res, { item: req.params.id ? await occupancy.blockOr404(req.params.id) : null, form: req.body, errors: err.errors, status: 422 });
  }
});
admin.post('/occupancy/blocks', saveBlock('blocked'));

admin.get('/occupancy/blocks/:id', asyncHandler(async (req, res) => {
  const item = await occupancy.blockOr404(req.params.id);
  await renderBlock(res, { item, form: occupancy.blockForm(item) });
}));
admin.post('/occupancy/blocks/:id', saveBlock('block_saved'));

admin.post('/occupancy/blocks/:id/delete', asyncHandler(async (req, res) => {
  const { first_date: date } = await occupancy.blockOr404(req.params.id);
  await occupancy.removeBlock(req.params.id);
  res.redirect(303, `/admin/rooms/occupancy?datum=${date}&notice=unblocked`);
}));

module.exports = { admin };
