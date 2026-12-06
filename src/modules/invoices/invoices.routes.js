const express = require('express');
const { asyncHandler, ValidationError, HttpError } = require('../../lib/errors');
const service = require('./invoices.service');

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

/**
 * Aktionen aus der Buchung: bei Fehlern die Buchung mit Meldung zeigen. bookings: das Buchungsmodul
 */
function bookingActions(bookings) {
  const r = express.Router();
  const act = (fn, notice) => asyncHandler(async (req, res) => {
    let bookingId;
    try {
      bookingId = await fn(req);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      req.params.id = req.params.bookingId || err.bookingId;
      if (!req.params.id) throw err;
      return bookings.renderAdminBooking(req, res, { errors: err.errors, status: 422 });
    }
    res.redirect(`/admin/bookings/${bookingId}?notice=${notice}#rechnungen`);
  });

  r.post('/bookings/:bookingId/create', act(async (req) => {
    const inv = await service.createForBooking(req.params.bookingId, req.user.id);
    if (req.body.send === '1') await service.sendInvoice(inv.id, req.user);
    return req.params.bookingId;
  }, 'invoice'));

  r.post('/:id/cancel', act(async (req) => {
    const inv = await service.getInvoice(req.params.id);
    try {
      const storno = await service.cancelInvoice(inv.id, req.user);
      if (req.body.send === '1') await service.sendInvoice(storno.id, req.user);
    } catch (err) {
      if (err instanceof ValidationError) err.bookingId = inv.booking_id;
      throw err;
    }
    return inv.booking_id;
  }, 'invoice_cancelled'));

  r.post('/:id/send', act(async (req) => {
    const inv = await service.getInvoice(req.params.id);
    try {
      await service.sendInvoice(inv.id, req.user);
    } catch (err) {
      if (err instanceof ValidationError) err.bookingId = inv.booking_id;
      throw err;
    }
    return inv.booking_id;
  }, 'message'));
  return r;
}

/* ---------- Öffentlich ---------- */

/** Rechnung über den geheimen Link der Buchung */
function makePublic(bookings) {
  const pub = express.Router();
  pub.get('/buchung/:token/rechnung/:id', asyncHandler(async (req, res) => {
    const b = await bookings.bookingByToken(req.params.token);
    const f = await service.pdfFile(req.params.id).catch(() => null);
    if (!f || f.invoice.booking_id !== b.id) throw new HttpError(404, 'Rechnung nicht gefunden');
    res.set('X-Robots-Tag', 'noindex');
    sendPdf(res, f, { download: req.query.download === '1' });
  }));
  return pub;
}

module.exports = { admin, bookingActions, makePublic };
