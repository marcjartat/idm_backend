const express = require('express');
const repo = require('./categories.repository');
const service = require('./categories.service');
const targets = require('./targets');
const color = require('../../lib/color');
const { asyncHandler, ValidationError, HttpError } = require('../../lib/errors');

const NOTICES = {
  created: 'Kategorie angelegt.',
  saved: 'Kategorie gespeichert.',
  deleted: 'Kategorie gelöscht.',
};

const admin = express.Router();

// Ohne Ziel: zum ersten aktiven Ziel
admin.get('/', (req, res) => {
  const first = targets.active()[0];
  if (!first) return res.render('categories/admin/list', { title: 'Kategorien', target: null, targets: [], categories: [], notice: null });
  res.redirect(`/admin/categories/${first.type}`);
});

// :type → req.target (unbekannt oder ausgeschaltet: 404)
admin.param('type', (req, res, next, type) => {
  req.target = targets.get(type);
  if (!req.target) return next(new HttpError(404, 'Diese Entität hat keine Kategorien.'));
  next();
});

const base = (req) => `/admin/categories/${req.target.type}`;

admin.get('/:type', asyncHandler(async (req, res) => {
  const list = await repo.list(req.target);
  const trs = await service.tr.allFor(list.map((c) => c.id));
  const categories = list.map((c) => ({ ...c, badge: color.badge(c.badge_bg, c.badge_fg), langs: service.tr.status(c, trs[c.id]) }));
  res.render('categories/admin/list', {
    title: `Kategorien (${req.target.label})`, target: req.target, targets: targets.active(), categories,
    notice: NOTICES[req.query.notice] || null,
  });
}));

async function renderForm(req, res, { category = null, form = {}, errors = {}, status = 200, notice = null, fromBody = false }) {
  const trForm = service.tr.form(category ? await service.tr.of(category.id) : null, fromBody ? req.body : null);
  res.status(status).render('categories/admin/form', {
    title: category ? category.label : 'Neue Kategorie', target: req.target, category, form, errors, notice, trForm,
  });
}

admin.get('/:type/new', asyncHandler((req, res) => renderForm(req, res, {})));

admin.post('/:type', asyncHandler(async (req, res) => {
  try {
    const id = await service.create(req.target, req.body, req.user);
    res.redirect(`${base(req)}/${id}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(req, res, { form: req.body, errors: err.errors, status: 422, fromBody: true });
  }
}));

admin.get('/:type/:id', asyncHandler(async (req, res) => {
  const category = await service.getOr404(req.target, req.params.id);
  await renderForm(req, res, { category, form: service.toForm(category), notice: NOTICES[req.query.notice] || null });
}));

admin.post('/:type/:id', asyncHandler(async (req, res) => {
  try {
    await service.update(req.target, req.params.id, req.body, req.user);
    res.redirect(`${base(req)}/${req.params.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const category = await service.getOr404(req.target, req.params.id);
    await renderForm(req, res, { category, form: req.body, errors: err.errors, status: 422, fromBody: true });
  }
}));

admin.post('/:type/:id/delete', asyncHandler(async (req, res) => {
  try {
    await service.remove(req.target, req.params.id);
    res.redirect(`${base(req)}?notice=deleted`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const category = await service.getOr404(req.target, req.params.id);
    await renderForm(req, res, { category, form: service.toForm(category), errors: err.errors, status: 422 });
  }
}));

/* ---------- JSON-API: aktive Kategorien einer Entität, z. B. für Filter ---------- */

const api = express.Router();

api.get('/:type', asyncHandler(async (req, res) => {
  const target = targets.get(req.params.type);
  if (!target) return res.status(404).json({ error: 'not_found' });
  const list = (await repo.list(target)).filter((c) => c.is_active);
  res.json({ lang: req.lang, data: (await service.localized(list, req.lang)).map((x) => x.out) });
}));

module.exports = { admin, api };
