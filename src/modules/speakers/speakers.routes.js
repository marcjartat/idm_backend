const express = require('express');
const repo = require('./speakers.repository');
const service = require('./speakers.service');
const { asyncHandler, ValidationError } = require('../../lib/errors');
const { richText } = require('../../lib/richtext');

const NOTICES = { created: 'Eintrag angelegt.', saved: 'Änderungen gespeichert.', deleted: 'Eintrag gelöscht.' };

const admin = express.Router();

admin.get('/', asyncHandler(async (req, res) => {
  res.render('speakers/admin/list', { title: 'Referent:innen', speakers: await repo.list(), notice: NOTICES[req.query.notice] || null });
}));

function renderForm(res, { speaker = null, form = {}, errors = {}, status = 200, notice = null }) {
  res.status(status).render('speakers/admin/form', { title: speaker ? speaker.name : 'Neue:r Referent:in', speaker, form, errors, notice });
}

const echo = (body) => ({ ...body, bio: richText(body.bio) || '' });

admin.get('/new', (req, res) => renderForm(res, {}));

admin.post('/', asyncHandler(async (req, res) => {
  try {
    const id = await service.create(req.body, req.user);
    res.redirect(`/admin/speakers/${id}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    renderForm(res, { form: echo(req.body), errors: err.errors, status: 422 });
  }
}));

admin.get('/:id', asyncHandler(async (req, res) => {
  const speaker = await service.getOr404(req.params.id);
  renderForm(res, { speaker, form: service.toForm(speaker), notice: NOTICES[req.query.notice] || null });
}));

admin.post('/:id', asyncHandler(async (req, res) => {
  try {
    await service.update(req.params.id, req.body, req.user);
    res.redirect(`/admin/speakers/${req.params.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    renderForm(res, { speaker: await service.getOr404(req.params.id), form: echo(req.body), errors: err.errors, status: 422 });
  }
}));

admin.post('/:id/delete', asyncHandler(async (req, res) => {
  try {
    await service.remove(req.params.id);
    res.redirect('/admin/speakers?notice=deleted');
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const speaker = await service.getOr404(req.params.id);
    renderForm(res, { speaker, form: service.toForm(speaker), errors: err.errors, status: 422 });
  }
}));

module.exports = { admin };
