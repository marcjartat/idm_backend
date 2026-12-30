const express = require('express');
const config = require('../../config');
const { asyncHandler, ValidationError, HttpError } = require('../../lib/errors');
const { text } = require('../../lib/input');
const service = require('./payments.service');
const repo = require('./payments.repository');
const orders = require('../orders/orders.service');

/* ---------- Öffentlich ---------- */

// Adressen unter /buchung/<geheimer Link des Auftrags>, gleich was darin steckt
const pub = express.Router();

const startAndGo = async (req, res, providerKey) => {
  const b = await orders.byToken(req.params.token);
  try {
    res.redirect(303, await service.start(b, providerKey));
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await orders.renderPublic(req, res, b, { errors: err.errors, status: 422 });
  }
};

// Direkt nach dem Buchen: mit dem gewählten Anbieter gleich weiter; sonst zur Auswahl auf der Buchungsseite
pub.get('/buchung/:token/bezahlen', asyncHandler(async (req, res) => {
  const b = await orders.byToken(req.params.token);
  const offered = (await orders.payable(b)) || [];
  const key = b.hold_until && offered.some((p) => p.key === b.payment_provider) ? b.payment_provider : null;
  if (!key) return res.redirect(`${orders.pagePath(b)}#bezahlen`);
  await startAndGo(req, res, key);
}));

pub.post('/buchung/:token/bezahlen', asyncHandler((req, res) => startAndGo(req, res, text(req.body.provider) || '')));

// Statt der Online-Zahlung auf Rechnung buchen
pub.post('/buchung/:token/rechnung', asyncHandler(async (req, res) => {
  const b = await orders.byToken(req.params.token);
  try {
    await orders.toInvoice(b);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return orders.renderPublic(req, res, b, { errors: err.errors, status: 422 });
  }
  res.redirect(303, `${orders.pagePath(b)}?notice=by_invoice`);
}));

// Rückkehr vom Anbieter
pub.get('/buchung/:token/zahlung/:paymentId', asyncHandler(async (req, res) => {
  const b = await orders.byToken(req.params.token);
  const wasWaiting = b.waiting;
  const outcome = await service.handleReturn(b, req.params.paymentId, { query: req.query, cancelled: req.query.abbruch === '1' });
  // Zahlung aus einem Frontend gestartet: dorthin zurück
  const front = service.frontendReturn(await repo.findById(req.params.paymentId), outcome);
  if (front) return res.redirect(303, front);
  const to = orders.pagePath(b);
  if (outcome === 'paid') return res.redirect(`${to}?${wasWaiting ? 'neu=1&' : ''}notice=paid`);
  if (outcome === 'processing') return res.redirect(`${to}?notice=payment_pending`);
  res.redirect(`${to}?notice=payment_failed#bezahlen`);
}));

// Benachrichtigungen der Anbieter. Antwort 200 auch bei unbekannter Kennung, damit nicht endlos wiederholt wird.
// GET: mPAY24 ruft die Confirmation-URL mit den Werten in der Adresse auf
pub.all('/zahlung/webhook/:provider', express.raw({ type: '*/*', limit: '256kb' }), asyncHandler(async (req, res, next) => {
  if (req.method !== 'POST' && req.method !== 'GET') return next();
  const raw = Buffer.isBuffer(req.body) ? req.body : null;
  let body = raw ? null : req.body;
  if (raw) { try { body = JSON.parse(raw.toString('utf8')); } catch (err) { body = Object.fromEntries(new URLSearchParams(raw.toString('utf8'))); } }
  try {
    await service.handleWebhook(req.params.provider, { rawBody: raw, body: body || {}, headers: req.headers, query: req.query });
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) throw err;
    if (err.status === 400) return res.status(400).send('invalid');
    console.error(`Webhook ${req.params.provider}:`, err.message);
    return res.status(500).send('error'); // Anbieter versucht es später erneut
  }
  res.send('ok');
}));

// Testzahlung (nur lokal)
const testPayment = async (id) => {
  if (!config.payments.testProvider) throw new HttpError(404, 'Nicht gefunden');
  const p = await repo.findById(id);
  if (!p || p.provider !== 'test') throw new HttpError(404, 'Zahlung nicht gefunden');
  return p;
};

pub.get('/zahlung/test/:id', asyncHandler(async (req, res) => {
  const p = await testPayment(req.params.id);
  const b = await orders.load(p.order_id);
  res.set('Cache-Control', 'no-store');
  res.render('payments/test', { title: 'Testzahlung', payment: p, order: b, pagePath: orders.pagePath(b), done: p.status !== 'pending' });
}));

pub.post('/zahlung/test/:id', asyncHandler(async (req, res) => {
  const p = await testPayment(req.params.id);
  const b = await orders.load(p.order_id);
  const outcome = ['paid', 'failed', 'cancelled', 'processing'].includes(req.body.outcome) ? req.body.outcome : 'cancelled';
  if (p.status === 'pending') await repo.update(p.id, { provider_status: outcome });
  const back = `/buchung/${b.access_token}/zahlung/${p.id}${outcome === 'cancelled' ? '?abbruch=1' : ''}`;
  res.redirect(303, back);
}));

/* ---------- API für Frontends ---------- */

/**
 * POST /api/bookings/:token/payments { provider, return_url }
 * Startet einen Zahlungsversuch. return_url (optional): Seite im Frontend, auf die es danach zurückgeht,
 * mit ?zahlung=paid|processing|failed; nur Origins aus BOOKING_RETURN_ORIGINS bzw. von BOOKING_PAGE_URL, ROOM_REQUEST_PAGE_URL.
 * Ohne: zurück auf die Seite des Auftrags im Frontend, falls dort eine eingestellt ist, sonst in dieser App.
 * Auch unter /api/room-requests/:token/payments.
 * → { redirect_url }: dorthin den Browser schicken (Bezahlseite des Anbieters)
 */
const api = express.Router();
api.use(express.json({ limit: '20kb' }));
api.post('/:token/payments', asyncHandler(async (req, res) => {
  const b = await orders.byToken(req.params.token);
  const j = req.body && typeof req.body === 'object' ? req.body : {};
  try {
    let returnUrl = null;
    if (j.return_url != null && j.return_url !== '') {
      returnUrl = service.validReturnUrl(j.return_url);
      if (!returnUrl) throw new ValidationError({ return_url: 'Diese Rückkehr-Adresse ist nicht erlaubt (BOOKING_RETURN_ORIGINS).' });
    } else if (orders.pageUrl(b) !== config.publicUrl + orders.pagePath(b)) {
      // Ohne Angabe: zurück auf die Seite des Auftrags im eigenen Frontend
      returnUrl = service.validReturnUrl(orders.pageUrl(b));
    }
    const provider = j.provider != null && typeof j.provider !== 'object' ? String(j.provider) : (b.payment_provider || '');
    const url = await service.start(b, provider, { returnUrl });
    res.status(201).json({ data: { redirect_url: url } });
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    res.status(422).json({ error: 'validation', errors: err.errors });
  }
}));

/** POST /api/bookings/:token/invoice: von der offenen Online-Zahlung auf Rechnung wechseln (wenn payments.invoice gesetzt ist) → { page_url } */
api.post('/:token/invoice', asyncHandler(async (req, res) => {
  const b = await orders.byToken(req.params.token);
  try {
    await orders.toInvoice(b);
    res.json({ data: { page_url: orders.pageUrl(b) } });
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    res.status(422).json({ error: 'validation', errors: err.errors });
  }
}));

/* ---------- Verwaltung ---------- */

const admin = express.Router();

const ADMIN_NOTICES = { limit: 'Grenze gespeichert.', mode_test: 'Umgeschaltet auf Testmodus.', mode_live: 'Umgeschaltet auf Produktivbetrieb: Ab jetzt wird echtes Geld abgebucht.' };

async function renderList(req, res, { errors = {}, status: httpStatus = 200, limitForm = null } = {}) {
  const l = service.limit();
  const status = service.STATUSES[req.query.status] ? req.query.status : null;
  res.status(httpStatus).render('payments/admin/list', {
    title: 'Online-Zahlungen', payments: await service.list({ status }), status, statuses: service.STATUSES,
    counts: await service.countByStatus(), providers: service.providerOverview(), holdMinutes: config.payments.holdMinutes,
    modes: service.MODES, over: service.OVER, canWrite: require('../../lib/access').can(req.user, 'payments', 'write'),
    limitForm: limitForm || { online_max: l.max == null ? '' : (l.max / 100).toFixed(2).replace('.', ','), over_limit: l.over }, errors, notice: ADMIN_NOTICES[req.query.notice] || null,
  });
}

admin.get('/', asyncHandler((req, res) => renderList(req, res)));

// Test- oder Produktivbetrieb eines Anbieters umschalten
admin.post('/providers/:key/mode', asyncHandler(async (req, res) => {
  if (!req.user.is_admin) throw new HttpError(403, 'Test oder Produktiv umschalten dürfen nur Admins.');
  const mode = String(req.body.mode || '');
  try {
    await service.setMode(req.params.key, mode, req.user);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    req.query = {};
    return renderList(req, res, { errors: err.errors, status: 422 });
  }
  res.redirect(`/admin/payments?notice=mode_${mode}`);
}));

// Online-Zahlung höchstens bis zu einem Betrag
admin.post('/limit', asyncHandler(async (req, res) => {
  try {
    await service.saveLimit(req.body, req.user);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderList(req, res, { errors: err.errors, status: 422, limitForm: req.body });
  }
  res.redirect('/admin/payments?notice=limit');
}));

/* Aktionen aus dem Auftrag; bei Fehlern seine Seite mit Meldung zeigen */
const orderActions = express.Router();
const back = (res, orderId, notice) => orders.adminRedirect(res, orderId, { notice, anchor: 'zahlungen', fallback: '/admin/payments' });

orderActions.post('/:id/refresh', asyncHandler(async (req, res) => {
  const p = await service.findById(req.params.id);
  if (!p) throw new HttpError(404, 'Zahlung nicht gefunden');
  try {
    await service.refresh(p.id);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) throw err;
    return orders.renderAdmin(req, res, p.order_id, { errors: { payment: `Abfrage beim Anbieter fehlgeschlagen: ${err.message}` }, status: 502 });
  }
  await back(res, p.order_id, 'payment_checked');
}));

orderActions.post('/orders/:orderId/refund', asyncHandler(async (req, res) => {
  try {
    await service.refundManually(req.params.orderId, req.body, req.user);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return orders.renderAdmin(req, res, req.params.orderId, { errors: err.errors, status: 422 });
  }
  await back(res, req.params.orderId, 'refund');
}));

module.exports = { pub, api, admin, orderActions };
