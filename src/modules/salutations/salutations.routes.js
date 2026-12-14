// Verwaltung der Anreden (/admin/salutations). Die Auswahl für Frontends steht in …/bookings/options.
const express = require('express');
const service = require('./salutations.service');
const { asyncHandler, ValidationError } = require('../../lib/errors');

const NOTICES = { created: 'Anrede angelegt.', saved: 'Änderungen gespeichert.', deleted: 'Anrede gelöscht.' };
const TR_FIELDS = [{ name: 'label', label: 'Bezeichnung' }, { name: 'greeting', label: 'Briefanrede' }];

const admin = express.Router();

admin.get('/', asyncHandler(async (req, res) => {
  const [list, usage] = await Promise.all([service.list(), service.usage()]);
  const trs = await service.tr.allFor(list.map((s) => s.id));
  const rows = list.map((s) => ({ ...s, usage_count: usage[s.salutation_key] || 0, langs: service.tr.status(s, trs[s.id]) }));
  res.render('salutations/admin/list', { title: 'Anreden', rows, notice: NOTICES[req.query.notice] || null });
}));

async function renderForm(res, { salutation = null, form = {}, errors = {}, status = 200, notice = null }) {
  const usage = salutation ? (await service.usage())[salutation.salutation_key] || 0 : 0;
  const trForm = service.tr.form(salutation ? await service.tr.of(salutation.id) : null, form.tr_present === '1' ? form : null);
  res.status(status).render('salutations/admin/form', {
    title: salutation ? salutation.label : 'Neue Anrede', salutation, usage, form, errors, notice, trForm, trFields: TR_FIELDS,
  });
}

admin.get('/new', asyncHandler(async (req, res) => renderForm(res, {})));

admin.post('/', asyncHandler(async (req, res) => {
  try {
    const id = await service.create(req.body, req.user);
    res.redirect(`/admin/salutations/${id}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(res, { form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.get('/:id', asyncHandler(async (req, res) => {
  const salutation = await service.getOr404(req.params.id);
  await renderForm(res, { salutation, form: service.toForm(salutation), notice: NOTICES[req.query.notice] || null });
}));

admin.post('/:id', asyncHandler(async (req, res) => {
  try {
    await service.update(req.params.id, req.body, req.user);
    res.redirect(`/admin/salutations/${req.params.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(res, { salutation: await service.getOr404(req.params.id), form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.post('/:id/delete', asyncHandler(async (req, res) => {
  try {
    await service.remove(req.params.id);
    res.redirect('/admin/salutations?notice=deleted');
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const salutation = await service.getOr404(req.params.id);
    await renderForm(res, { salutation, form: service.toForm(salutation), errors: err.errors, status: 422 });
  }
}));

module.exports = { admin };
