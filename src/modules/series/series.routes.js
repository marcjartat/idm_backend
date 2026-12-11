// Verwaltung der Reihen (/admin/series) und Liste für eigene Frontends (/api/series)
const express = require('express');
const service = require('./series.service');
const i18n = require('../../lib/i18n');
const { asyncHandler, ValidationError } = require('../../lib/errors');

const NOTICES = { created: 'Reihe angelegt.', saved: 'Änderungen gespeichert.', deleted: 'Reihe gelöscht.' };

const admin = express.Router();

admin.get('/', asyncHandler(async (req, res) => {
  const [list, usage] = await Promise.all([service.list(), service.usage()]);
  const trs = await service.tr.allFor(list.map((s) => s.id));
  const rows = list.map((s) => ({ ...s, usage_count: usage[s.id] || 0, langs: service.tr.status(s, trs[s.id]) }));
  res.render('series/admin/list', { title: 'Reihen', rows, notice: NOTICES[req.query.notice] || null });
}));

async function renderForm(res, { series = null, form = {}, errors = {}, status = 200, notice = null }) {
  const events = series ? await service.eventsOf(series.id) : [];
  const trForm = service.tr.form(series ? await service.tr.of(series.id) : null, form.tr_present === '1' ? form : null);
  res.status(status).render('series/admin/form', { title: series ? series.name : 'Neue Reihe', series, events, form, errors, notice, trForm });
}

admin.get('/new', asyncHandler(async (req, res) => renderForm(res, {})));

admin.post('/', asyncHandler(async (req, res) => {
  try {
    const id = await service.create(req.body, req.user);
    res.redirect(`/admin/series/${id}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(res, { form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.get('/:id', asyncHandler(async (req, res) => {
  const series = await service.getOr404(req.params.id);
  await renderForm(res, { series, form: service.toForm(series), notice: NOTICES[req.query.notice] || null });
}));

admin.post('/:id', asyncHandler(async (req, res) => {
  try {
    await service.update(req.params.id, req.body, req.user);
    res.redirect(`/admin/series/${req.params.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(res, { series: await service.getOr404(req.params.id), form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.post('/:id/delete', asyncHandler(async (req, res) => {
  try {
    await service.remove(req.params.id);
    res.redirect('/admin/series?notice=deleted');
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const series = await service.getOr404(req.params.id);
    await renderForm(res, { series, form: service.toForm(series), errors: err.errors, status: 422 });
  }
}));

/* ---------- API: aktive Reihen mit veröffentlichten Veranstaltungen ---------- */

const api = express.Router();

api.get('/', asyncHandler(async (req, res) => {
  const lang = i18n.pick(req.lang);
  const db = require('../../db/pool');
  const [rows] = await db.query(
    `SELECT s.id, s.series_key, s.name, COUNT(e.id) AS n FROM event_series s
     JOIN event_series_members m ON m.series_id = s.id JOIN events e ON e.id = m.event_id AND e.status = 'published'
     WHERE s.is_active = 1 GROUP BY s.id, s.series_key, s.name, s.sort_order ORDER BY s.sort_order, s.name`);
  const names = await service.tr.forLang(rows.map((r) => r.id), lang);
  res.json({ data: rows.map((r) => ({ id: r.id, key: r.series_key, name: (names[r.id] && names[r.id].name) || r.name, events: Number(r.n) })) });
}));

module.exports = { admin, api };
