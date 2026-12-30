// Warenkorb und Aufträge für das Frontend. Der Warenkorb liegt im Browser; hier wird er geprüft und abgeschickt (cart.js).
const express = require('express');
const i18n = require('../../lib/i18n');
const { asyncHandler, ValidationError } = require('../../lib/errors');
const cart = require('./cart');
const pages = require('./order.pages');
const service = require('./orders.service');

/* ---------- API ----------
 * POST /api/cart/check          Warenkorb prüfen, legt nichts an → Positionen mit Stand, Preisen und Fehlern, dazu die Zusammenfassung für die Kasse
 * POST /api/cart/orders         verbindlich abschicken → 201 { token, payment: { required }, … }; 422 { errors, positions }
 *   { lang, positions: [{ kind: 'booking' | 'room' | 'product', ref, … }], booker: { first_name, …, street, … }, payment, voucher_code, message,
 *     privacy_accepted, terms_accepted, signature, website }
 *   Position: booking = wie POST /api/occurrences/:id/bookings ohne persönliche Angaben (ref: Termin; booker: { participates, price, … } für die eigene Teilnahme),
 *   room = Zeitraum, persons, price_group, addons (ref: Raum); product = quantity, price_group, bei Leihgegenständen Zeitraum (ref: Produkt)
 *   signature: aus der letzten Prüfung. Hat sich seither etwas geändert, kommt 422 mit errors.changed statt einer Bestellung zu anderen Bedingungen.
 *   Mit Dateien (Nachweise): multipart mit Feld cart = JSON und Dateien item<i>_file.<person>.<schlüssel>
 * GET  /api/orders/:token       Auftrag mit Positionen, Zahlung, Rechnungen; linked: die anderen aus demselben Warenkorb
 * POST /api/orders/:token/payments | invoice   online bezahlen bzw. auf Rechnung wechseln (Modul payments)
 */
const api = express.Router();
api.use(express.json({ limit: '500kb' }));
const parse = (req, res, next) => (req.is('multipart/form-data') ? require('../bookings/bookings.routes').parseForm(req, res, next) : next());
/** Der Warenkorb als JSON, bei multipart aus dem Feld cart */
function jsonOf(req) {
  if (!req.is('multipart/form-data')) return req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  if (req.uploadError) throw new ValidationError({ positions: req.uploadError });
  try {
    const j = JSON.parse(String((req.body && req.body.cart) || '{}'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch (err) {
    throw new ValidationError({ positions: 'Das Feld cart enthält kein gültiges JSON.' });
  }
}
const context = (req) => {
  const json = jsonOf(req);
  return [json, { files: req.files || [], lang: i18n.pick(json.lang != null ? json.lang : req.lang), ip: req.ip }];
};
api.post('/check', parse, asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store').json({ data: await cart.check(...context(req)) });
}));
api.post('/orders', parse, asyncHandler(async (req, res) => {
  try {
    const [json, opts] = context(req);
    const r = await cart.submit(json, opts);
    const order = await service.byToken(r.token);
    res.status(201).set('Cache-Control', 'no-store').json({ data: { ...await pages.toApi(order, opts.lang), payment_required: r.pending, thanks: r.thanks } });
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    res.status(422).json({ error: 'validation', errors: err.errors, positions: err.positions || [] });
  }
}));

const orderApi = express.Router();
orderApi.get('/:token', asyncHandler(async (req, res) => {
  const order = await service.byToken(req.params.token);
  res.set('Cache-Control', 'no-store').json({ data: await pages.toApi(order, i18n.pick(req.query.lang ? req.lang : order.lang)) });
}));

const pub = express.Router();
pub.get('/auftrag/:token', asyncHandler((req, res) => pages.renderPublic(req, res)));

module.exports = { api, orderApi, pub };
