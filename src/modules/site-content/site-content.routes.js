// Verwaltung „Texte und Links“ (/admin/site-content): Seitenname und Kontakt, Textbausteine, Links.
// Ausgabe für Frontends in GET /api/config.
const express = require('express');
const service = require('./site-content.service');
const { find } = require('./site-content.search');
const access = require('../../lib/access');
const { asyncHandler, ValidationError } = require('../../lib/errors');

const NOTICES = {
  settings: 'Seitenname und Kontakt gespeichert.', created: 'Angelegt.', saved: 'Änderungen gespeichert.', deleted: 'Gelöscht.',
};
const SETTINGS_TR = [{ name: 'site_name', label: 'Seitenname' }, { name: 'contact_name', label: 'Kontakt: Name' }];
const LINK_TR = [{ name: 'label', label: 'Bezeichnung' }, { name: 'url', label: 'Adresse', hint: 'Leer = die deutsche Adresse.' }];

const admin = express.Router();

async function renderIndex(req, res, { errors = {}, form = null, status = 200 } = {}) {
  const [s, texts, links] = await Promise.all([service.getSettings(), service.listTexts(), service.listLinks()]);
  const textLangs = await service.textLangs(texts);
  const linkTrs = await service.trLink.allFor(links.map((l) => l.id));
  res.status(status).render('site-content/admin/index', {
    title: 'Texte und Links', errors, notice: NOTICES[req.query.notice] || null,
    form: form || service.settingsToForm(s),
    trForm: service.trSettings.form(form ? null : await service.trSettings.of(1), form && form.tr_present === '1' ? form : null),
    trFields: SETTINGS_TR,
    texts: texts.map((t) => ({ ...t, langs: textLangs[t.id] })),
    links: links.map((l) => ({ ...l, langs: service.trLink.status({ label: l.label }, linkTrs[l.id]) })),
  });
}

admin.get('/', asyncHandler(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 500);
  if (!q) return renderIndex(req, res);
  res.render('site-content/admin/search', { title: 'Texte und Links: Suche', result: await find(q, { ui: access.can(req.user, 'translations', 'read') }) });
}));

admin.post('/settings', asyncHandler(async (req, res) => {
  try {
    await service.saveSettings(req.body, req.user);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderIndex(req, res, { errors: err.errors, form: req.body, status: 422 });
  }
  res.redirect('/admin/site-content?notice=settings');
}));

/* ---------- Texte ---------- */

async function renderText(res, { item = null, form = {}, errors = {}, status = 200, notice = null }) {
  const format = item && item.is_system ? item.text_format : form.text_format === 'plain' ? 'plain' : 'html';
  const tr = service.trText[format];
  res.status(status).render('site-content/admin/text', {
    title: item ? item.label : 'Neuer Text', item, form, errors, notice, format, formats: service.FORMATS,
    trForm: tr.form(item ? await tr.of(item.id) : null, form.tr_present === '1' ? form : null),
    trStatus: item ? tr.status({ body: item.body }, await tr.of(item.id)) : null,
  });
}

admin.get('/texts/new', asyncHandler((req, res) => renderText(res, { form: { text_format: 'html' } })));

admin.post('/texts', asyncHandler(async (req, res) => {
  try {
    const id = await service.createText(req.body, req.user);
    res.redirect(`/admin/site-content/texts/${id}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderText(res, { form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.get('/texts/:id', asyncHandler(async (req, res) => {
  const item = await service.findText(req.params.id);
  await renderText(res, { item, form: service.textToForm(item), notice: NOTICES[req.query.notice] || null });
}));

admin.post('/texts/:id', asyncHandler(async (req, res) => {
  try {
    await service.updateText(req.params.id, req.body, req.user);
    res.redirect(`/admin/site-content/texts/${req.params.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderText(res, { item: await service.findText(req.params.id), form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.post('/texts/:id/delete', asyncHandler(async (req, res) => {
  try {
    await service.removeText(req.params.id);
    res.redirect('/admin/site-content?notice=deleted');
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const item = await service.findText(req.params.id);
    await renderText(res, { item, form: service.textToForm(item), errors: err.errors, status: 422 });
  }
}));

/* ---------- Links ---------- */

async function renderLink(res, { item = null, form = {}, errors = {}, status = 200, notice = null }) {
  res.status(status).render('site-content/admin/link', {
    title: item ? item.label : 'Neuer Link', item, form, errors, notice, trFields: LINK_TR,
    trForm: service.trLink.form(item ? await service.trLink.of(item.id) : null, form.tr_present === '1' ? form : null),
  });
}

admin.get('/links/new', asyncHandler((req, res) => renderLink(res, {})));

admin.post('/links', asyncHandler(async (req, res) => {
  try {
    const id = await service.createLink(req.body, req.user);
    res.redirect(`/admin/site-content/links/${id}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderLink(res, { form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.get('/links/:id', asyncHandler(async (req, res) => {
  const item = await service.findLink(req.params.id);
  await renderLink(res, { item, form: service.linkToForm(item), notice: NOTICES[req.query.notice] || null });
}));

admin.post('/links/:id', asyncHandler(async (req, res) => {
  try {
    await service.updateLink(req.params.id, req.body, req.user);
    res.redirect(`/admin/site-content/links/${req.params.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderLink(res, { item: await service.findLink(req.params.id), form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.post('/links/:id/delete', asyncHandler(async (req, res) => {
  try {
    await service.removeLink(req.params.id);
    res.redirect('/admin/site-content?notice=deleted');
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const item = await service.findLink(req.params.id);
    await renderLink(res, { item, form: service.linkToForm(item), errors: err.errors, status: 422 });
  }
}));

module.exports = { admin };
