// Aufträge in der Verwaltung: eine Liste für alles, was gebucht oder angefragt ist. Bearbeitet wird auf der Seite des jeweiligen Moduls.
const express = require('express');
const service = require('./orders.service');
const { asyncHandler, ValidationError, HttpError } = require('../../lib/errors');
const { text } = require('../../lib/input');
const { withTransaction } = require('../../db/pool');
const repo = require('./orders.repository');
const kinds = require('./kinds');
const flow = require('./flow');
const pages = require('./order.pages');

const admin = express.Router();

admin.get('/', asyncHandler(async (req, res) => {
  const d = await service.list(req.query, req.user);
  /** Adresse der Liste mit geänderten Filtern; die Seite beginnt dabei von vorn */
  const link = (change) => {
    const q = { art: d.kind, stand: d.state, zahlung: d.unpaid ? 'offen' : null, q: d.q || null, ...change };
    const s = new URLSearchParams(Object.entries(q).filter(([, v]) => v)).toString();
    return `/admin/orders${s ? `?${s}` : ''}`;
  };
  res.render('orders/list', { title: 'Aufträge', d, link, states: service.STATES, paymentStatuses: service.PAYMENT_STATUSES });
}));

/* ---------- Auftrag mit eigener Seite (mehrere Positionen oder einzelne Produkte) ---------- */

/** Adresse einer Position ohne eigene Seite */
admin.get('/item/:itemId', asyncHandler(async (req, res) => {
  const [it] = await repo.itemById(req.params.itemId);
  if (!it) throw new HttpError(404, 'Position nicht gefunden');
  res.redirect(`/admin/orders/${it.order_id}`);
}));
admin.get('/:id', asyncHandler((req, res) => pages.renderAdmin(req, res, req.params.id)));

/** Aktion am Auftrag; bei falschen Angaben dieselbe Seite mit Meldung */
const act = (path, notice, fn) => admin.post(path, asyncHandler(async (req, res) => {
  await pages.adminOrder(req, req.params.id, 'write', req.params.itemId || null);
  try {
    await fn(req);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return pages.renderAdmin(req, res, req.params.id, { errors: err.errors, status: 422 });
  }
  res.redirect(303, `/admin/orders/${req.params.id}?notice=${notice}`);
}));
const notify = (req) => req.body.notify === '1';
act('/:id/confirm', 'confirm', (req) => flow.decide(req.params.id, 'confirm', req.body, req.user));
act('/:id/decline', 'decline', (req) => flow.decide(req.params.id, 'decline', req.body, req.user));
act('/:id/invoice', 'invoice_switch', (req) => flow.toInvoice(req.params.id, { user: req.user, force: req.body.force === '1', notify: notify(req) }));
act('/:id/cancel', 'cancel', (req) => flow.cancel(req.params.id, null, { user: req.user, body: req.body, notify: notify(req) }));
act('/:id/items/:itemId/cancel', 'cancel', (req) => flow.cancel(req.params.id, req.params.itemId, { user: req.user, body: req.body, notify: notify(req) }));
act('/:id/payment', 'payment', (req) => flow.setPayment(req.params.id, req.body.payment_status, req.user));
act('/:id/note', 'note', (req) => withTransaction((conn) => repo.update(conn, req.params.id, { internal_note: (text(req.body.internal_note) || '').slice(0, 5000) || null }, req.user.id)));
act('/:id/items/:itemId/action', 'action', async (req) => {
  const [it] = await repo.itemById(req.params.itemId);
  const k = it && kinds.get(it.kind);
  if (!k || !k.action) throw new HttpError(404, 'Unbekannte Aktion');
  await k.action(it.id, String(req.body.action || ''), req.user);
});

module.exports = { admin };
