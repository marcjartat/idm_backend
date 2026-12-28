const express = require('express');
const { asyncHandler, ValidationError, HttpError } = require('../../lib/errors');
const service = require('./invoices.service');
const orders = require('../orders/orders.service');

const sendPdf = (res, f, { download = false } = {}) => {
  res.type('application/pdf');
  res.set('Cache-Control', 'private, no-store');
  res.set('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(f.filename)}`);
  res.send(f.content);
};

/* ---------- Verwaltung ---------- */

const admin = express.Router();

const NOTICES = { settings: 'Einstellungen gespeichert.' };

admin.get('/', asyncHandler(async (req, res) => {
  const range = service.readRange(req.query);
  const q = String(req.query.q || '').trim().slice(0, 100) || null;
  const invoices = Object.keys(range.errors).length ? [] : await service.list({ from: range.from, to: range.to, q });
  res.render('invoices/admin/list', {
    title: 'Rechnungen', invoices, errors: range.errors, missing: await service.missingSellerData(),
    filter: { from: req.query.from || '', to: req.query.to || '', q: q || '' }, titles: service.TITLES,
    notice: NOTICES[req.query.notice] || null,
  });
}));

admin.get('/export.csv', asyncHandler(async (req, res) => {
  const range = service.readRange(req.query);
  if (Object.keys(range.errors).length) throw new HttpError(400, Object.values(range.errors)[0]);
  const csv = await service.exportCsv(range);
  const name = `Rechnungen${range.from ? '_ab_' + range.from : ''}${range.to ? '_bis_' + range.to : ''}.csv`;
  res.type('text/csv; charset=utf-8');
  res.set('Cache-Control', 'private, no-store');
  res.set('Content-Disposition', `attachment; filename="${name}"`);
  res.send(csv);
}));

async function renderSettings(req, res, { form = null, errors = {}, status = 200 } = {}) {
  const s = await service.getSettings();
  res.status(status).render('invoices/admin/settings', {
    title: 'Einstellungen für Rechnungen', form: form || service.settingsToForm(s), errors,
    missing: await service.missingSellerData(), notice: NOTICES[req.query.notice] || null,
  });
}

admin.get('/settings', asyncHandler((req, res) => renderSettings(req, res)));

admin.post('/settings', asyncHandler(async (req, res) => {
  try {
    await service.saveSettings(req.body, req.user);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderSettings(req, res, { form: req.body, errors: err.errors, status: 422 });
  }
  res.redirect('/admin/invoices/settings?notice=settings');
}));

admin.get('/:id/pdf', asyncHandler(async (req, res) => {
  sendPdf(res, await service.pdfFile(req.params.id), { download: req.query.download === '1' });
}));

/* Aktionen aus dem Auftrag: bei Fehlern seine Seite mit Meldung zeigen */
const orderActions = express.Router();

/** fn(req, orderId) führt die Aktion aus; der Auftrag steht in der Adresse oder ergibt sich aus der Rechnung */
const act = (fn, notice) => asyncHandler(async (req, res) => {
  const orderId = req.params.orderId || (await service.getInvoice(req.params.id)).order_id;
  try {
    await fn(req, orderId);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return orders.renderAdmin(req, res, orderId, { errors: err.errors, status: 422 });
  }
  await orders.adminRedirect(res, orderId, { notice, anchor: 'rechnungen', fallback: '/admin/invoices' });
});

orderActions.post('/orders/:orderId/create', act(async (req, orderId) => {
  const inv = await service.createForOrder(orderId, req.user.id);
  if (req.body.send === '1') await service.sendInvoice(inv.id, req.user);
}, 'invoice'));

orderActions.post('/:id/cancel', act(async (req) => {
  const storno = await service.cancelInvoice(req.params.id, req.user);
  if (req.body.send === '1') await service.sendInvoice(storno.id, req.user);
}, 'invoice_cancelled'));

orderActions.post('/:id/send', act((req) => service.sendInvoice(req.params.id, req.user), 'message'));

/* ---------- Öffentlich ---------- */

/** Rechnung über den geheimen Link des Auftrags */
const pub = express.Router();
pub.get('/buchung/:token/rechnung/:id', asyncHandler(async (req, res) => {
  const order = await orders.byToken(req.params.token);
  const f = await service.pdfFile(req.params.id).catch(() => null);
  if (!f || f.invoice.order_id !== order.id) throw new HttpError(404, 'Rechnung nicht gefunden');
  res.set('X-Robots-Tag', 'noindex');
  sendPdf(res, f, { download: req.query.download === '1' });
}));

module.exports = { admin, orderActions, pub };
