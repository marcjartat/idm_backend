const express = require('express');
const repo = require('./products.repository');
const service = require('./products.service');
const extensions = require('./extensions');
const offers = require('./offers');
const { single } = require('../../lib/upload');
const { asyncHandler, ValidationError } = require('../../lib/errors');
const { richText } = require('../../lib/richtext');
const noteTr = require('../../lib/note-tr');

const NOTICES = { settings: 'Einstellung gespeichert.', created: 'Produkt angelegt. Bieten Sie es jetzt an einer Veranstaltung, einem Termin oder einem Raum an.', saved: 'Änderungen gespeichert.', deleted: 'Produkt gelöscht.', image: 'Bild gespeichert.', image_removed: 'Bild entfernt.', group: 'Gruppe gespeichert.', group_deleted: 'Gruppe gelöscht. Ihre Produkte bleiben.' };
const BASE = '/admin/products';
const admin = express.Router();

admin.get('/', asyncHandler(async (req, res) => {
  const products = await repo.list();
  for (const p of products) p.free = await service.available(p);
  res.render('products/list', { title: 'Produkte', products, payments: service.PAYMENTS, shop: await repo.settings(), online: require('../orders/amounts').paymentProviders().length > 0, kinds: service.KIND_LABELS, notice: NOTICES[req.query.notice] || null });
}));

admin.post('/settings', asyncHandler(async (req, res) => {
  await service.saveSettings(req.body, req.user);
  res.redirect(303, `${BASE}?notice=settings`);
}));

/* ---------- Gruppen ---------- */

const renderGroups = async (req, res, { errors = {}, status = 200 } = {}) => res.status(status).render('products/groups', {
  title: 'Produktgruppen', groups: (await repo.groups()).map((g) => ({ ...g, tr: noteTr.parse(g.label_tr) })), errors, notice: NOTICES[req.query.notice] || null,
});
admin.get('/groups', asyncHandler((req, res) => renderGroups(req, res)));
admin.post(['/groups', '/groups/:id'], asyncHandler(async (req, res) => {
  try {
    await service.saveGroup(req.params.id || null, req.body);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderGroups(req, res, { errors: err.errors, status: 422 });
  }
  res.redirect(303, `${BASE}/groups?notice=group`);
}));
admin.post('/groups/:id/delete', asyncHandler(async (req, res) => {
  await repo.removeGroup(req.params.id);
  res.redirect(303, `${BASE}/groups?notice=group_deleted`);
}));

/* ---------- Produkt ---------- */

async function renderForm(req, res, { id = null, body = null, errors = {}, status = 200 } = {}) {
  const product = id ? await service.getOr404(id) : null;
  const form = body ? { ...body, text: richText(body.text) || '' } : product ? await service.toForm(product) : { kind: 'goods', booking_mode: 'direct', counting: 'choice', is_active: '1' };
  res.status(status).render('products/form', {
    title: product ? product.name : 'Neues Produkt', product, form, errors, notice: NOTICES[req.query.notice] || null, kinds: service.KINDS, booking: service.BOOKING, counting: service.COUNTING,
    groups: (await repo.groups()).map((g) => ({ value: g.id, label: g.label })), tr: service.tr.form(product ? await service.tr.of(id) : {}, body),
    sections: await extensions.formSections(product, body), offers: product ? await repo.offersOf(id) : [], modes: offers.MODES,
  });
}

/** Aktion ausführen; bei falschen Angaben dasselbe Formular mit Meldungen */
const attempt = (fn, keepBody = false) => asyncHandler(async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(req, res, { id: req.params.id || null, body: keepBody ? req.body : null, errors: err.errors, status: 422 });
  }
});

admin.get('/new', asyncHandler((req, res) => renderForm(req, res)));
admin.get('/:id', asyncHandler((req, res) => renderForm(req, res, { id: req.params.id })));
admin.post('/', attempt(async (req, res) => res.redirect(303, `${BASE}/${await service.save(null, req.body, req.user)}?notice=created`), true));
admin.post('/:id', attempt(async (req, res) => {
  await service.save(req.params.id, req.body, req.user);
  res.redirect(303, `${BASE}/${req.params.id}?notice=saved`);
}, true));
admin.post('/:id/image', single('image'), attempt(async (req, res) => {
  if (req.uploadError || !req.file) throw new ValidationError({ upload: req.uploadError || 'Bitte ein Bild auswählen.' });
  await service.setImage(req.params.id, req.file, req.body, req.user);
  res.redirect(303, `${BASE}/${req.params.id}?notice=image`);
}));
admin.post('/:id/image/delete', attempt(async (req, res) => {
  await service.setImage(req.params.id, null, {}, req.user);
  res.redirect(303, `${BASE}/${req.params.id}?notice=image_removed`);
}));
admin.post('/:id/delete', attempt(async (req, res) => {
  await service.remove(req.params.id);
  res.redirect(303, `${BASE}?notice=deleted`);
}));

module.exports = { admin };
