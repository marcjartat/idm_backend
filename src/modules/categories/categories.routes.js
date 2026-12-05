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
  const categories = (await repo.list(req.target)).map((c) => ({ ...c, badge: color.badge(c.badge_bg, c.badge_fg) }));
  res.render('categories/admin/list', {
    title: `Kategorien (${req.target.label})`, target: req.target, targets: targets.active(), categories,
    notice: NOTICES[req.query.notice] || null,
  });
}));

function renderForm(req, res, { category = null, form = {}, errors = {}, status = 200, notice = null }) {
  res.status(status).render('categories/admin/form', {
    title: category ? category.label : 'Neue Kategorie', target: req.target, category, form, errors, notice,
  });
}

admin.get('/:type/new', (req, res) => renderForm(req, res, {}));

admin.post('/:type', asyncHandler(async (req, res) => {
  try {
    const id = await service.create(req.target, req.body, req.user);
    res.redirect(`${base(req)}/${id}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    renderForm(req, res, { form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.get('/:type/:id', asyncHandler(async (req, res) => {
  const category = await service.getOr404(req.target, req.params.id);
  renderForm(req, res, { category, form: service.toForm(category), notice: NOTICES[req.query.notice] || null });
}));

admin.post('/:type/:id', asyncHandler(async (req, res) => {
  try {
    await service.update(req.target, req.params.id, req.body, req.user);
    res.redirect(`${base(req)}/${req.params.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const category = await service.getOr404(req.target, req.params.id);
    renderForm(req, res, { category, form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.post('/:type/:id/delete', asyncHandler(async (req, res) => {
  try {
    await service.remove(req.target, req.params.id);
    res.redirect(`${base(req)}?notice=deleted`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const category = await service.getOr404(req.target, req.params.id);
    renderForm(req, res, { category, form: service.toForm(category), errors: err.errors, status: 422 });
  }
}));

/* ---------- JSON-API: aktive Kategorien einer Entität, z. B. für Filter ---------- */

const api = express.Router();

api.get('/:type', asyncHandler(async (req, res) => {
  const target = targets.get(req.params.type);
  if (!target) return res.status(404).json({ error: 'not_found' });
  const list = (await repo.list(target)).filter((c) => c.is_active);
  res.json({ data: list.map((c) => ({ key: c.slug, label: c.label, badge: color.badgeApi(color.badge(c.badge_bg, c.badge_fg)) })) });
}));

module.exports = { admin, api };
