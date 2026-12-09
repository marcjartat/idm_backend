const express = require('express');
const repo = require('./pricing.repository');
const service = require('./pricing.service');
const { asyncHandler, ValidationError } = require('../../lib/errors');

const NOTICES = { created: 'Preisgruppe angelegt.', saved: 'Änderungen gespeichert.', deleted: 'Preisgruppe gelöscht.' };

// Alle Preislisten (Tabellen), um die Verwendung einer Gruppe zu zählen; gesetzt in index.js
let lists = [];
const setLists = (l) => { lists = l; };

const admin = express.Router();

admin.get('/', asyncHandler(async (req, res) => {
  const usage = await repo.groupUsage(lists);
  const list = await repo.listGroups();
  const trs = await service.tr.allFor(list.map((g) => g.id));
  const groups = list.map((g) => ({ ...g, usage_count: usage[g.id] || 0, langs: service.tr.status(g, trs[g.id]) }));
  res.render('pricing/admin/list', { title: 'Preisgruppen', groups, notice: NOTICES[req.query.notice] || null });
}));

async function renderForm(res, { group = null, form = {}, errors = {}, status = 200, notice = null }) {
  const usage = group ? (await repo.groupUsage(lists))[group.id] || 0 : 0;
  // Nach einem Fehler stehen die Übersetzungen im Formular (tr_present), sonst gespeicherte
  const trForm = service.tr.form(group ? await service.tr.of(group.id) : null, form.tr_present === '1' ? form : null);
  res.status(status).render('pricing/admin/form', { title: group ? group.label : 'Neue Preisgruppe', group, usage, form, errors, notice, trForm });
}

admin.get('/new', asyncHandler(async (req, res) => renderForm(res, {})));

admin.post('/', asyncHandler(async (req, res) => {
  try {
    const id = await service.createGroup(req.body, req.user);
    res.redirect(`/admin/price-groups/${id}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(res, { form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.get('/:id', asyncHandler(async (req, res) => {
  const group = await service.getGroupOr404(req.params.id);
  await renderForm(res, { group, form: service.groupToForm(group), notice: NOTICES[req.query.notice] || null });
}));

admin.post('/:id', asyncHandler(async (req, res) => {
  try {
    await service.updateGroup(req.params.id, req.body, req.user);
    res.redirect(`/admin/price-groups/${req.params.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(res, { group: await service.getGroupOr404(req.params.id), form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.post('/:id/delete', asyncHandler(async (req, res) => {
  try {
    await service.removeGroup(req.params.id, lists);
    res.redirect('/admin/price-groups?notice=deleted');
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const group = await service.getGroupOr404(req.params.id);
    await renderForm(res, { group, form: service.groupToForm(group), errors: err.errors, status: 422 });
  }
}));

module.exports = { admin, setLists };
