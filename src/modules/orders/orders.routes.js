// Aufträge in der Verwaltung: eine Liste für alles, was gebucht oder angefragt ist. Bearbeitet wird auf der Seite des jeweiligen Moduls.
const express = require('express');
const service = require('./orders.service');
const { asyncHandler } = require('../../lib/errors');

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

module.exports = { admin };
