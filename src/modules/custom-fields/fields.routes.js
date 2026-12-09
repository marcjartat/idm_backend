const express = require('express');
const repo = require('./fields.repository');
const service = require('./fields.service');
const targets = require('./targets');
const { asyncHandler, ValidationError, HttpError } = require('../../lib/errors');

const NOTICES = {
  created: 'Feld angelegt. Es erscheint jetzt im Formular jedes Eintrags.',
  saved: 'Feld gespeichert.',
  deleted: 'Feld gelöscht.',
};

const admin = express.Router();

// Ohne Ziel: zum ersten aktiven Ziel
admin.get('/', (req, res) => {
  const first = targets.active()[0];
  if (!first) return res.render('custom-fields/admin/list', {
    title: 'Inhaltsfelder', target: null, targets: [], fields: [], types: service.TYPES, notice: null,
  });
  res.redirect(`/admin/fields/${first.type}`);
});

// :type → req.target (unbekannt oder ausgeschaltet: 404)
admin.param('type', (req, res, next, type) => {
  req.target = targets.get(type);
  if (!req.target) return next(new HttpError(404, 'Diese Entität hat keine Inhaltsfelder.'));
  next();
});

const base = (req) => `/admin/fields/${req.target.type}`;

admin.get('/:type', asyncHandler(async (req, res) => {
  res.render('custom-fields/admin/list', {
    title: `Inhaltsfelder (${req.target.label})`,
    target: req.target,
    targets: targets.active(),
    fields: await (async () => {
      const list = await repo.listDefinitions(req.target);
      const trs = await service.tr.allFor(list.map((d) => d.id));
      return list.map((d) => ({ ...d, langs: service.tr.status(d, trs[d.id]) }));
    })(),
    types: service.TYPES,
    notice: NOTICES[req.query.notice] || null,
  });
}));

async function renderForm(req, res, { field = null, form = {}, errors = {}, status = 200, notice = null, fromBody = status !== 200 }) {
  const trForm = service.tr.form(field ? await service.tr.of(field.id) : null, fromBody ? req.body : null);
  res.status(status).render('custom-fields/admin/form', {
    title: field ? field.label : 'Neues Feld', target: req.target, field, form, errors, notice, types: service.TYPES, trForm,
  });
}

admin.get('/:type/new', asyncHandler((req, res) => renderForm(req, res, { form: { is_public: '1' } })));

admin.post('/:type', asyncHandler(async (req, res) => {
  try {
    const id = await service.createDefinition(req.target, req.body, req.user);
    res.redirect(`${base(req)}/${id}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(req, res, { form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.get('/:type/:id', asyncHandler(async (req, res) => {
  const field = await service.getDefinitionOr404(req.target, req.params.id);
  await renderForm(req, res, { field, form: service.definitionToForm(field), notice: NOTICES[req.query.notice] || null });
}));

admin.post('/:type/:id', asyncHandler(async (req, res) => {
  try {
    await service.updateDefinition(req.target, req.params.id, req.body, req.user);
    res.redirect(`${base(req)}/${req.params.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const field = await service.getDefinitionOr404(req.target, req.params.id);
    await renderForm(req, res, { field, form: { ...req.body, field_key: field.field_key, type: field.type }, errors: err.errors, status: 422 });
  }
}));

admin.post('/:type/:id/delete', asyncHandler(async (req, res) => {
  try {
    await service.deleteDefinition(req.target, req.params.id);
    res.redirect(`${base(req)}?notice=deleted`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const field = await service.getDefinitionOr404(req.target, req.params.id);
    await renderForm(req, res, { field, form: service.definitionToForm(field), errors: err.errors, status: 422, fromBody: false });
  }
}));

module.exports = { admin };
