// Verwaltung der Raumbuchung (/admin/rooms): Freigaben und Kombinationen
const express = require('express');
const service = require('./rooms.service');
const { asyncHandler, ValidationError } = require('../../lib/errors');

const NOTICES = { released: 'Freigaben gespeichert.', created: 'Kombination angelegt.', saved: 'Änderungen gespeichert.', deleted: 'Kombination gelöscht. Die Räume sind noch da.' };
const BASE = '/admin/rooms/combinations';

const admin = express.Router();

admin.get('/', asyncHandler(async (req, res) => {
  const [rooms, combinations] = await Promise.all([service.overview(), service.combinations()]);
  const trs = await service.tr.allFor(combinations.map((c) => c.id));
  res.render('room-booking/list', {
    title: 'Buchbare Räume', rooms, notice: NOTICES[req.query.notice] || null,
    combinations: combinations.map((c) => ({ ...c, langs: service.tr.status(c, trs[c.id]) })),
  });
}));

admin.post('/', asyncHandler(async (req, res) => {
  await service.setBookable(req.body, req.user);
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
  await service.remove(req.params.id);
  res.redirect(303, '/admin/rooms?notice=deleted');
}));

module.exports = { admin };
