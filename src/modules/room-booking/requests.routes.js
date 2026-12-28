// Raumanfragen: Verwaltung (/admin/rooms/requests), API für das Frontend und die Seite einer Anfrage (/raumanfrage/:token).
// Öffentlich angefragt wird nur über die API; ein eigenes öffentliches Formular hat diese App nicht.
const express = require('express');
const service = require('./requests.service');
const occupancy = require('./occupancy.service');
const modules = require('../../lib/modules');
const outbox = require('../../lib/outbox');
const i18n = require('../../lib/i18n');
const { asyncHandler, ValidationError } = require('../../lib/errors');

const scalar = (v) => (v == null || typeof v === 'object' ? '' : String(v));

/* ---------- Verwaltung ---------- */

const admin = express.Router();
const BASE = '/admin/rooms/requests';
const NOTICES = { created: 'Anfrage angelegt.', saved: 'Änderungen gespeichert.', confirm: 'Zugesagt. Der Raum ist jetzt belegt.', decline: 'Anfrage abgesagt.', cancel: 'Storniert. Der Raum ist wieder frei.' };

admin.get('/', asyncHandler(async (req, res) => {
  const status = service.STATUSES[req.query.status] ? req.query.status : null;
  const list = (await service.find({ status: status ? [status] : null })).map((r) => ({ ...r, price: service.priceLine(r) }));
  res.render('room-booking/requests', { title: 'Raumanfragen', list, status, statuses: service.STATUSES, counts: await service.counts(), notice: NOTICES[req.query.notice] || null });
}));

async function renderEdit(res, { item = null, form, errors = {}, status = 200 }) {
  const targets = (await service.targets(i18n.MAIN, { all: true })).filter((t) => t.available || (item && t.id === item.target.id));
  res.status(status).render('room-booking/request_form', { title: item ? `${item.number} bearbeiten` : 'Neue Raumanfrage', item, form, errors, targets, mails: modules.isEnabled('messages') });
}

/** Zeitraum und Personen aus der Adresse */
const spanQuery = (query) => Object.fromEntries(['first_date', 'start_time', 'last_date', 'end_time', 'persons'].map((k) => [k, scalar(query[k])]));

admin.get('/find', asyncHandler(async (req, res) => {
  const q = spanQuery(req.query);
  let result = null;
  let errors = {};
  if (q.first_date) {
    const r = service.readSpan(q, { admin: true });
    errors = r.errors;
    if (!Object.keys(errors).length) result = await occupancy.findRooms(r.v);
  }
  res.status(Object.keys(errors).length ? 422 : 200).render('room-booking/request_find', { title: 'Freien Raum finden', q, errors, result });
}));

admin.get('/new', asyncHandler((req, res) => renderEdit(res, { form: { ...spanQuery(req.query), target: scalar(req.query.target), notify: '1' } })));

const save = asyncHandler(async (req, res) => {
  const id = req.params.id || null;
  try {
    const saved = await service.save(id, req.body, req.user);
    const confirm = !id && req.body.confirm === '1';
    if (confirm) await service.confirmNew(saved, req.body, req.user);
    res.redirect(303, `${BASE}/${saved}?notice=${id ? 'saved' : confirm ? 'confirm' : 'created'}`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderEdit(res, { item: id ? await service.getOr404(id) : null, form: req.body, errors: err.errors, status: 422 });
  }
});
admin.post('/', save);

async function renderShow(req, res, { form = {}, errors = {}, status = 200 } = {}) {
  const r = await service.getOr404(req.params.id);
  const live = ['requested', 'confirmed'].includes(r.status);
  const mails = modules.isEnabled('messages');
  res.status(status).render('room-booking/request', {
    title: `Raumanfrage ${r.number}`, r, form, errors, statuses: service.STATUSES, notice: NOTICES[req.query.notice] || null,
    price: service.priceLine(r), priceInput: service.moneyInput(r.price_cents),
    issues: live ? await occupancy.warningsForRequest(r) : [], rivals: r.status === 'requested' ? await service.rivals(r) : [],
    mails, entries: mails ? await outbox.list({ refType: 'room_request', refId: r.id, channel: 'email', limit: 50 }) : [], outboxStatuses: outbox.STATUSES,
  });
}
admin.get('/:id', asyncHandler((req, res) => renderShow(req, res)));
admin.get('/:id/edit', asyncHandler(async (req, res) => {
  const item = await service.getOr404(req.params.id);
  await renderEdit(res, { item, form: service.toForm(item) });
}));
admin.post('/:id', save);

for (const action of ['confirm', 'decline', 'cancel']) {
  admin.post(`/:id/${action}`, asyncHandler(async (req, res) => {
    try {
      await service.decide(req.params.id, action, req.body, req.user);
      res.redirect(303, `${BASE}/${req.params.id}?notice=${action}`);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      await renderShow(req, res, { form: { ...req.body, action }, errors: err.errors, status: 422 });
    }
  }));
}

/* ---------- Öffentlich ---------- */

const pub = express.Router();

pub.get('/raumanfrage/:token', asyncHandler(async (req, res) => {
  const r = await service.byToken(req.params.token, req.query.lang ? req.lang : null);
  Object.assign(res.locals, require('../../lib/i18n-views').viewLocals(r.useLang));
  res.set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex');
  res.render('room-booking/public/show', { title: `${i18n.t(r.useLang, 'room.request')} ${r.number}`, r, price: service.priceLine(r, r.useLang) });
}));

/* ---------- API ----------
 * GET  /api/rooms                 freigegebene Räume und Kombinationen
 * GET  /api/rooms/:id             dazu Pflichtfelder, Hinweistexte und Datenschutz-Adresse
 * POST /api/rooms/:id/requests    { first_date, start_time, last_date, end_time, persons, message, requester: { first_name, last_name, company, email, phone },
 *                                   privacy_accepted, website (Falle für Bots, leer lassen), lang } → 201 mit token; 422 { errors }
 * GET  /api/room-requests/:token  Stand der Anfrage
 */
const api = express.Router();
api.use(express.json({ limit: '50kb' }));

api.get('/', asyncHandler(async (req, res) => {
  const lang = i18n.pick(req.lang);
  res.json({ data: (await service.targets(lang)).map((t) => service.targetToApi(t, lang)) });
}));

api.get('/:id', asyncHandler(async (req, res) => {
  const lang = i18n.pick(req.lang);
  const t = await service.targetOr404(req.params.id, lang);
  const privacy = await service.privacyUrl(lang);
  res.json({ data: {
    ...service.targetToApi(t, lang), note: i18n.t(lang, 'room.request_note'), privacy_url: privacy,
    hints: { last_date: i18n.t(lang, 'room.last_date_hint'), time: i18n.t(lang, 'room.time_hint'), message: i18n.t(lang, 'room.message_hint'), email: i18n.t(lang, 'erq.email_hint') },
    fields: { required: ['first_date', 'first_name', 'last_name', 'email', ...(privacy ? ['privacy_accepted'] : [])], optional: ['start_time', 'last_date', 'end_time', 'persons', 'company', 'phone', 'message'] },
  } });
}));

api.post('/:id/requests', asyncHandler(async (req, res) => {
  const json = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const who = json.requester && typeof json.requester === 'object' ? json.requester : {};
  const body = { bk_hp: scalar(json.website), privacy: json.privacy_accepted === true ? '1' : '' };
  for (const f of ['first_date', 'start_time', 'last_date', 'end_time', 'persons', 'message']) body[f] = scalar(json[f]);
  for (const f of ['first_name', 'last_name', 'company', 'email', 'phone']) body[f] = scalar(who[f]);
  try {
    const { token } = await service.create(req.params.id, body, { lang: json.lang != null ? json.lang : req.lang, source: 'api' });
    const r = await service.byToken(token);
    res.status(201).json({ data: { ...service.toApi(r, r.useLang), token, thanks: i18n.t(r.useLang, 'room.thanks') } });
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    res.status(422).json({ error: 'validation', errors: err.errors });
  }
}));

const tokenApi = express.Router();
tokenApi.get('/:token', asyncHandler(async (req, res) => {
  const r = await service.byToken(req.params.token, req.query.lang ? req.lang : null);
  res.set('Cache-Control', 'no-store').json({ data: service.toApi(r, r.useLang) });
}));

module.exports = { admin, pub, api, tokenApi };
