// Raumanfragen und Raumbuchungen: Verwaltung (/admin/rooms/requests), API für das Frontend und die Seite der Kund:innen (/raumanfrage/:token).
// Öffentlich angefragt und gebucht wird nur über die API; ein eigenes öffentliches Formular hat diese App nicht.
const express = require('express');
const service = require('./requests.service');
const occupancy = require('./occupancy.service');
const booking = require('./booking.service');
const rules = require('./rules');
const prices = require('./prices');
const orders = require('../orders/orders.repository');
const addons = require('../orders/addons');
const roomAddons = require('./room-addons');
const sections = require('../orders/sections');
const { PAYMENT_STATUSES, paymentLabel } = require('../orders/amounts');
const access = require('../../lib/access');
const config = require('../../config');
const modules = require('../../lib/modules');
const outbox = require('../../lib/outbox');
const i18n = require('../../lib/i18n');
const { viewLocals } = require('../../lib/i18n-views');
const { asyncHandler, ValidationError } = require('../../lib/errors');

const scalar = (v) => (v == null || typeof v === 'object' ? '' : String(v));

/* ---------- Verwaltung ---------- */

const admin = express.Router();
const BASE = '/admin/rooms/requests';
const NOTICES = {
  created: 'Anfrage angelegt.', saved: 'Änderungen gespeichert.', confirm: 'Zugesagt. Der Raum ist jetzt belegt.', decline: 'Anfrage abgesagt.', cancel: 'Storniert. Der Raum ist wieder frei.',
  addons: 'Zusätze geändert.', payment: 'Zahlungsstatus geändert.', payment_checked: 'Status beim Zahlungsanbieter abgefragt.', refund: 'Erstattung eingereiht, sie wird beim Anbieter ausgeführt.',
  invoice: 'Rechnung erstellt.', invoice_cancelled: 'Rechnung storniert (Storno-Rechnung erstellt).', retry: 'Nachricht wird erneut versucht.', resent: 'Nachricht erneut eingereiht.', message: 'Nachricht eingereiht.',
};

admin.get('/', asyncHandler(async (req, res) => {
  const status = service.STATUSES[req.query.status] ? req.query.status : null;
  const list = (await service.find({ status: status ? [status] : null })).map((r) => ({ ...r, price: service.totalLine(r), status_text: service.statusText(r) }));
  res.render('room-booking/requests', { title: 'Räume: Anfragen und Buchungen', list, status, statuses: service.STATUSES, counts: await service.counts(), notice: NOTICES[req.query.notice] || null });
}));

async function renderEdit(res, { item = null, form, errors = {}, status = 200 }) {
  const targets = (await service.targets(i18n.MAIN, { all: true })).filter((t) => t.available || (item && t.id === item.target.id));
  res.status(status).render('room-booking/request_form', { title: item ? `${item.number} bearbeiten` : 'Neue Raumanfrage', item, form, errors, targets, priceGroups: [...new Map(targets.flatMap((t) => t.pricing.rows).map((r) => [r.group_slug, r.group_label]))].map(([value, label]) => ({ value, label })), mails: modules.isEnabled('messages'),
    paymentOptions: service.paymentOptions(item && item.payment_options), countries: require('../../lib/countries').options(config.booking.topCountries), invoices: modules.isEnabled('invoices') });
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
  const live = ['requested', 'pending', 'confirmed'].includes(r.status);
  const mails = modules.isEnabled('messages');
  // Rechnungen und Online-Zahlungen nur mit deren Recht; Felder beim Stornieren nur mit „bearbeiten“
  const order = await orders.findById(r.order_id);
  const extra = (await sections.admin(order)).filter((s) => access.can(req.user, s.name, 'read'));
  const cancelFields = ['pending', 'confirmed'].includes(r.status) ? (await sections.cancel(order)).filter((s) => access.can(req.user, s.name, 'write')) : [];
  const sent = mails ? (await Promise.all([['room_request', r.id], ['order', r.order_id]].map(([refType, refId]) => outbox.list({ refType, refId, channel: 'email', limit: 50 })))).flat() : [];
  res.status(status).render('room-booking/request', {
    title: `${r.kind === 'booking' ? 'Raumbuchung' : 'Raumanfrage'} ${r.number}`, r, form, errors, statusText: service.statusText(r), sections: extra, cancelSections: cancelFields,
    paymentOptions: service.paymentOptions(), paymentDefault: rules.usablePayment(r.payment_options), paymentStatuses: PAYMENT_STATUSES, paymentLabel: paymentLabel(r), notice: NOTICES[req.query.notice] || null,
    price: service.priceLine(r), total: r.addons_cents ? service.totalLine(r) : null, priceLines: await prices.linesOf(r.id), money: service.money, priceInput: service.moneyInput(r.price_cents),
    issues: live ? await occupancy.warningsForRequest(r) : [], rivals: r.status === 'requested' ? await service.rivals(r) : [],
    mails, entries: sent.sort((a, b) => new Date(b.created_at) - new Date(a.created_at)), outboxStatuses: outbox.STATUSES,
  });
}
admin.get('/:id', asyncHandler((req, res) => renderShow(req, res)));
admin.use('/:id/addons', require('../orders/addons.routes')(renderShow, (id) => `${BASE}/${id}`));
admin.get('/:id/edit', asyncHandler(async (req, res) => {
  const item = await service.getOr404(req.params.id);
  await renderEdit(res, { item, form: service.toForm(item) });
}));
admin.post('/:id', save);

for (const action of ['confirm', 'decline', 'cancel', 'payment']) {
  admin.post(`/:id/${action}`, asyncHandler(async (req, res) => {
    try {
      if (action === 'payment') await booking.setPayment(req.params.id, req.body.payment_status, req.user);
      else await service.decide(req.params.id, action, req.body, req.user);
      res.redirect(303, `${BASE}/${req.params.id}?notice=${action}`);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      await renderShow(req, res, { form: { ...req.body, action }, errors: err.errors, status: 422 });
    }
  }));
}

/* ---------- Öffentlich ---------- */

const pub = express.Router();

const PUBLIC_NOTICES = { paid: 'page.notice.paid', payment_pending: 'page.notice.payment_pending', payment_failed: 'page.notice.payment_failed' };

/** Auch für andere Module (z. B. Bezahlen) mit Fehlern */
async function renderPublic(req, res, { errors = {}, status = 200 } = {}) {
  const r = await service.byToken(req.params.token, req.query.lang ? req.lang : null);
  Object.assign(res.locals, require('../../lib/i18n-views').viewLocals(r.useLang));
  res.set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex');
  const notice = PUBLIC_NOTICES[req.query.notice];
  res.status(status).render('room-booking/public/show', {
    title: `${i18n.t(r.useLang, r.kind === 'booking' ? 'room.booking' : 'room.request')} ${r.number}`, r, errors, price: service.priceLine(r, r.useLang), total: r.addons_cents ? service.totalLine(r, r.useLang) : null, token: req.params.token,
    notice: notice ? i18n.t(r.useLang, notice) : null, noticeWarn: req.query.notice !== 'paid',
    sections: await sections.public(await orders.findById(r.order_id)), manage: await booking.manageState(r),
  });
}
pub.get('/raumanfrage/:token', asyncHandler((req, res) => renderPublic(req, res)));

pub.post('/raumanfrage/:token/stornieren', asyncHandler(async (req, res) => {
  try {
    await booking.cancelByCustomer(req.params.token, req.query.lang ? req.lang : null);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderPublic(req, res, { errors: err.errors, status: 422 });
  }
  res.redirect(303, `/raumanfrage/${req.params.token}${req.query.lang ? `?lang=${encodeURIComponent(req.lang)}` : ''}`);
}));

/* ---------- API ----------
 * GET  /api/rooms                 freigegebene Räume und Kombinationen; mode: direct (direkt buchbar) | request (nur anfragen)
 * GET  /api/rooms/:id             dazu Pflichtfelder, Hinweistexte und Datenschutz-Adresse; booking: dasselbe fürs direkte Buchen oder null
 *                                 prices: Preiszeilen mit Preisgruppe und Bedingungen
 *                                 price_group (Schlüssel) geht bei check, bookings und requests mit, wenn es mehrere Preisgruppen gibt
 * POST /api/rooms/:id/check       { first_date, start_time, last_date, end_time, persons } → state: direct (frei, buchbar) | request (nur anfragen,
 *                                   reasons: warum) | unavailable (belegt), Preis, Wahl der Zahlung; legt nichts an
 * POST /api/rooms/:id/bookings    wie requests, dazu requester: { street, postal_code, city, country, vat_id }, terms_accepted, payment ('invoice' oder
 *                                   Anbieter) → 201 mit token; status pending: weiter mit POST /api/room-requests/:token/payments; 422 { errors }
 * POST /api/rooms/:id/requests    { first_date, start_time, last_date, end_time, persons, message, requester: { first_name, last_name, company, email, phone },
 *                                   privacy_accepted, website (Falle für Bots, leer lassen), lang } → 201 mit token; 422 { errors }
 *   addons bei check, bookings und requests: [{ product, quantity }] (Modul products), Angebot unter addons in GET …/:id und check
 * GET  /api/room-requests/:token  Stand der Anfrage bzw. Buchung mit Zahlung, Rechnungen und Storno-Möglichkeit
 * POST /api/room-requests/:token/cancel    selbst stornieren bzw. Anfrage zurückziehen (can_cancel)
 * POST /api/room-requests/:token/payments  online bezahlen (Modul payments)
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
  const direct = rules.isDirect(t);
  const terms = direct ? await booking.termsUrl(lang) : null;
  const pay = direct ? rules.payChoices(t.rules.payment_options) : null;
  res.json({ data: {
    ...service.targetToApi(t, lang), prices: prices.rowsToApi(t.pricing, lang), conditions: direct ? rules.conditions(t.rules, lang) : [],
    // Zusätze (Produkte) oder null; Preise ohne Zeitraum je Einheit, mit Zeitraum und Bestand über …/check
    addons: await addons.api(await roomAddons.offer(t, null, { lang }), lang),
    booking: direct ? {
      note: i18n.t(lang, 'room.booking_note'), terms_url: terms,
      payment: pay && pay.online.length ? { invoice: pay.invoice, online: pay.online.map((p) => ({ key: p.key, label: p.label, hint: p.hint || null })) } : null,
      fields: {
        required: ['first_date', 'first_name', 'last_name', 'email', ...(pay && t.pricing.mode !== 'free' ? service.ADDRESS : []), ...(privacy ? ['privacy_accepted'] : []), ...(terms ? ['terms_accepted'] : [])],
        optional: ['start_time', 'last_date', 'end_time', 'persons', 'company', 'phone', 'message', ...(pay ? [] : service.ADDRESS), 'country', 'vat_id'],
      },
    } : null,
    note: i18n.t(lang, 'room.request_note'), privacy_url: privacy,
    hints: { last_date: i18n.t(lang, 'room.last_date_hint'), time: i18n.t(lang, 'room.time_hint'), message: i18n.t(lang, 'room.message_hint'), email: i18n.t(lang, 'room.email_hint') },
    fields: { required: ['first_date', 'first_name', 'last_name', 'email', ...(privacy ? ['privacy_accepted'] : [])], optional: ['start_time', 'last_date', 'end_time', 'persons', 'company', 'phone', 'message'] },
  } });
}));

/** JSON in die Felder des Formulars übersetzen, damit dieselben Prüfungen gelten */
function bodyFromJson(raw) {
  const json = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const who = json.requester && typeof json.requester === 'object' ? json.requester : {};
  const body = { bk_hp: scalar(json.website), privacy: json.privacy_accepted === true ? '1' : '', terms: json.terms_accepted === true ? '1' : '', payment: scalar(json.payment) };
  for (const f of ['first_date', 'start_time', 'last_date', 'end_time', 'persons', 'message', 'price_group']) body[f] = scalar(json[f]);
  for (const f of ['first_name', 'last_name', 'company', 'email', 'phone', 'street', 'postal_code', 'city', 'country', 'vat_id']) body[f] = scalar(who[f]);
  return { body, lang: json.lang, json };
}

/** Antwort 422 { errors } bei falschen Angaben */
const checked = (fn) => asyncHandler(async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    res.status(422).json({ error: 'validation', errors: err.errors });
  }
});

/** Anfrage oder Buchung samt allem, was das Frontend auf ihrer Seite zeigt */
async function fullApi(r) {
  const lang = r.useLang;
  const order = await orders.findById(r.order_id);
  const [state, more, shown] = await Promise.all([booking.manageState(r), sections.apiData(order, lang), sections.public(order)]);
  const inv = shown.find((s) => s.name === 'invoices');
  const visible = r.payment_status !== 'none';
  const T = (key, vars) => i18n.t(lang, key, vars);
  const { formatDateTime } = viewLocals(lang);
  const lines = await prices.linesOf(r.id);
  const extra = (await addons.active(r.id)).filter((x) => x.total_cents);
  const base = service.toApi(r, lang);
  const open = r.status === 'requested';
  if (more.payments) {
    const until = more.payments.hold_until;
    more.payments = { ...more.payments, text: until ? T('room.pay.held', { time: formatDateTime(until) }) : ['pending', 'expired'].includes(r.status) ? T('room.pay.expired') : null };
  }
  return {
    ...base, price: { ...base.price, tax_text: prices.taxText(r.price_cents, lines.length ? lines.map((l) => l.tax_rate) : [r.tax_rate], lang) },
    total: { ...base.total, tax_text: prices.taxText(r.total_cents, [...(lines.length ? lines.map((l) => l.tax_rate) : [r.price_cents ? r.tax_rate : null]), ...extra.map((x) => x.tax_rate)], lang) },
    can_cancel: state.can_cancel, cancel_until: state.until,
    cancel_text: state.until ? T(state.can_cancel ? 'room.cancel_until' : 'room.cancel_over', { date: formatDateTime(state.until) }) : null,
    cancel_confirm_text: state.can_cancel ? T(open ? 'manage.withdraw_confirm' : 'room.cancel_confirm') : null,
    refund_text: state.can_cancel && r.payment_status === 'paid' ? T(r.payment_method === 'online' ? 'manage.refund_online' : 'manage.refund_transfer') : null,
    payment: visible ? { status: r.payment_status, status_text: i18n.t(lang, `booking.payment_status.${r.payment_status}`), method: r.payment_method, method_text: i18n.t(lang, `booking.payment_method.${r.payment_method}`) } : null,
    invoices: inv ? inv.data.invoices.map((i) => ({ number: i.number, kind: i.kind, date: i.invoice_date, gross_cents: i.gross_cents, cancelled: !!i.cancelled_by_id, pdf_url: `${config.publicUrl}/buchung/${r.access_token}/rechnung/${i.id}` })) : [],
    ...more, addons_open_note: addons.openNote(more.addons, lang),
  };
}

const post = (create, thanks) => checked(async (req, res) => {
  const { body, lang, json } = bodyFromJson(req.body);
  const { token } = await create(req.params.id, body, { lang: lang != null ? lang : req.lang, source: 'api', json });
  const r = await service.byToken(token);
  res.status(201).json({ data: { ...await fullApi(r), token, thanks: i18n.t(r.useLang, r.status === 'pending' ? 'room.note.pending' : thanks) } });
});
api.post('/:id/requests', post(service.create, 'room.thanks'));
api.post('/:id/bookings', post(booking.create, 'room.thanks_booked'));

api.post('/:id/check', checked(async (req, res) => {
  const { body, lang, json } = bodyFromJson(req.body);
  res.set('Cache-Control', 'no-store').json({ data: await booking.check(req.params.id, body, i18n.pick(lang != null ? lang : req.lang), json) });
}));

const tokenApi = express.Router();
tokenApi.get('/:token', asyncHandler(async (req, res) => {
  const r = await service.byToken(req.params.token, req.query.lang ? req.lang : null);
  res.set('Cache-Control', 'no-store').json({ data: await fullApi(r) });
}));
tokenApi.post('/:token/cancel', checked(async (req, res) => {
  const lang = req.query.lang ? req.lang : null;
  await booking.cancelByCustomer(req.params.token, lang);
  res.set('Cache-Control', 'no-store').json({ data: await fullApi(await service.byToken(req.params.token, lang)) });
}));

module.exports = { admin, pub, api, tokenApi, renderShow, renderPublic };
