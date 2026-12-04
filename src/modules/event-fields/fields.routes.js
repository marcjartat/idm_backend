const express = require('express');
const repo = require('./fields.repository');
const service = require('./fields.service');
const { asyncHandler, ValidationError } = require('../../lib/errors');

const NOTICES = {
  created: 'Feld angelegt. Es erscheint jetzt im Formular jeder Veranstaltung.',
  saved: 'Feld gespeichert.',
  deleted: 'Feld gelöscht.',
};

const admin = express.Router();

admin.get('/', asyncHandler(async (req, res) => {
  res.render('event-fields/admin/list', {
    title: 'Inhaltsfelder',
    fields: await repo.listDefinitions(),
    types: service.TYPES,
    notice: NOTICES[req.query.notice] || null,
    errors: {},
  });
}));

function renderForm(res, { field = null, form = {}, errors = {}, status = 200, notice = null }) {
  res.status(status).render('event-fields/admin/form', {
    title: field ? field.label : 'Neues Feld', field, form, errors, notice, types: service.TYPES,
  });
}

admin.get('/new', (req, res) => renderForm(res, { form: { is_public: '1' } }));

admin.post('/', asyncHandler(async (req, res) => {
  try {
    const id = await service.createDefinition(req.body, req.user);
    res.redirect(`/admin/fields/${id}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    renderForm(res, { form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.get('/:id', asyncHandler(async (req, res) => {
  const field = await service.getDefinitionOr404(req.params.id);
  renderForm(res, { field, form: service.definitionToForm(field), notice: NOTICES[req.query.notice] || null });
}));

admin.post('/:id', asyncHandler(async (req, res) => {
  try {
    await service.updateDefinition(req.params.id, req.body, req.user);
    res.redirect(`/admin/fields/${req.params.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const field = await service.getDefinitionOr404(req.params.id);
    renderForm(res, { field, form: { ...req.body, field_key: field.field_key, type: field.type }, errors: err.errors, status: 422 });
  }
}));

admin.post('/:id/delete', asyncHandler(async (req, res) => {
  try {
    await service.deleteDefinition(req.params.id);
    res.redirect('/admin/fields?notice=deleted');
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const field = await service.getDefinitionOr404(req.params.id);
    renderForm(res, { field, form: service.definitionToForm(field), errors: err.errors, status: 422 });
  }
}));

module.exports = { admin };
