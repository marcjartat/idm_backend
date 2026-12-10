// Verwaltung: Katalog externer Buchungssysteme (/admin/booking-systems)
const express = require('express');
const systems = require('./booking-systems');
const { asyncHandler, ValidationError } = require('../../lib/errors');

const NOTICES = { created: 'Buchungssystem angelegt.', saved: 'Änderungen gespeichert.', deleted: 'Buchungssystem gelöscht.' };

const admin = express.Router();

admin.get('/', asyncHandler(async (req, res) => {
  const [list, usage] = await Promise.all([systems.list(), systems.usage()]);
  const trs = await systems.tr.allFor(list.map((s) => s.id));
  const rows = list.map((s) => ({ ...s, usage_count: usage[s.id] || 0, langs: systems.tr.status(s, trs[s.id]) }));
  res.render('bookings/admin/systems/list', { title: 'Externe Buchungssysteme', rows, notice: NOTICES[req.query.notice] || null });
}));

async function renderForm(res, { system = null, form = {}, errors = {}, status = 200, notice = null }) {
  const usage = system ? (await systems.usage())[system.id] || 0 : 0;
  const trForm = systems.tr.form(system ? await systems.tr.of(system.id) : null, form.tr_present === '1' ? form : null);
  res.status(status).render('bookings/admin/systems/form', { title: system ? system.name : 'Neues Buchungssystem', system, usage, form, errors, notice, trForm });
}

admin.get('/new', asyncHandler(async (req, res) => renderForm(res, {})));

admin.post('/', asyncHandler(async (req, res) => {
  try {
    const id = await systems.create(req.body, req.user);
    res.redirect(`/admin/booking-systems/${id}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(res, { form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.get('/:id', asyncHandler(async (req, res) => {
  const system = await systems.getOr404(req.params.id);
  await renderForm(res, { system, form: systems.toForm(system), notice: NOTICES[req.query.notice] || null });
}));

admin.post('/:id', asyncHandler(async (req, res) => {
  try {
    await systems.update(req.params.id, req.body, req.user);
    res.redirect(`/admin/booking-systems/${req.params.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(res, { system: await systems.getOr404(req.params.id), form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.post('/:id/delete', asyncHandler(async (req, res) => {
  try {
    await systems.remove(req.params.id);
    res.redirect('/admin/booking-systems?notice=deleted');
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const system = await systems.getOr404(req.params.id);
    await renderForm(res, { system, form: systems.toForm(system), errors: err.errors, status: 422 });
  }
}));

module.exports = { admin };
