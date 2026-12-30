const express = require('express');
const multer = require('multer');
const config = require('../../config');
const repo = require('./bookings.repository');
const service = require('./bookings.service');
const { limitToApi } = require('../orders/amounts');
const manage = require('./booking-manage');
const tickets = require('./booking-tickets');
const i18n = require('../../lib/i18n');
const { asyncHandler, ValidationError, HttpError } = require('../../lib/errors');

// Öffentliches Formular als multipart, damit Erweiterungen Dateien (z. B. Nachweise) mitschicken können
const upload = multer({ storage: multer.memoryStorage(), defParamCharset: 'utf8', limits: { fileSize: config.maxUploadBytes, files: 60, fields: 2000 } });
const parseForm = (req, res, next) => upload.any()(req, res, (err) => {
  if (err) {
    req.uploadError = err.code === 'LIMIT_FILE_SIZE'
      ? i18n.t(req.lang, 'booking.err.file_too_big', { mb: Math.round(config.maxUploadBytes / 1024 / 1024) })
      : i18n.t(req.lang, 'booking.err.form_unreadable');
    req.body = req.body || {};
  }
  next();
});

/* ---------- Öffentlich ---------- */

const pub = express.Router();

async function renderForm(res, ctx, { form, errors = {}, status = 200 }) {
  const o = ctx.occurrence;
  res.status(status).render('bookings/public/form', {
    title: `${i18n.t(ctx.lang, ctx.isRequest ? 'booking.kind.request' : 'booking.kind.booking')}: ${o.event_title}`,
    ctx, o, form, errors, qtyField: service.qtyField,
  });
}

pub.get('/buchen/:id', asyncHandler(async (req, res) => {
  const ctx = await service.formContext(req.params.id, { lang: req.lang });
  await renderForm(res, ctx, { form: service.emptyForm(ctx) });
}));

pub.post('/buchen/:id', parseForm, asyncHandler(async (req, res) => {
  try {
    if (req.uploadError) throw new ValidationError({ booking: req.uploadError });
    const r = await service.create(req.params.id, req.body, { source: 'public', files: req.files || [], lang: req.lang, ip: req.ip });
    // Online bezahlen: gleich weiter zum Anbieter (Modul payments)
    res.redirect(303, r.status === 'pending' ? `/buchung/${r.token}/bezahlen` : `/buchung/${r.token}?neu=1`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const ctx = await service.formContext(req.params.id, { lang: req.lang });
    await renderForm(res, ctx, { form: service.echo(req.body), errors: err.errors, status: 422 });
  }
}));

/* Anfrage ohne Termin (Einstellung an der Veranstaltung) */

async function renderEventRequest(res, ctx, { form = {}, errors = {}, status = 200 }) {
  res.status(status).render('bookings/public/event_request', {
    title: `${i18n.t(ctx.lang, 'erq.title')}: ${ctx.event.title}`, ctx, form, errors,
  });
}

pub.get('/veranstaltungen/:slug/anfrage', asyncHandler(async (req, res) => {
  const ctx = await service.eventRequestContext(req.params.slug, { lang: req.lang });
  await renderEventRequest(res, ctx, { form: { quantity: String(ctx.minQuantity) } });
}));

pub.post('/veranstaltungen/:slug/anfrage', express.urlencoded({ extended: false, limit: '50kb' }), asyncHandler(async (req, res) => {
  try {
    const r = await service.createEventRequest(req.params.slug, req.body, { source: 'public', lang: req.lang });
    res.redirect(303, `/buchung/${r.token}?neu=1`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const ctx = await service.eventRequestContext(req.params.slug, { lang: req.lang });
    await renderEventRequest(res, ctx, { form: req.body, errors: err.errors, status: 422 });
  }
}));

/** Buchung über den geheimen Link; 404 ohne Hinweis, ob es die Buchung gibt */
async function byToken(token) {
  const b = /^[A-Za-z0-9_-]{43}$/.test(token) ? await repo.findByToken(token) : null;
  if (!b) throw new HttpError(404, 'Buchung nicht gefunden');
  return b;
}

// Hinweise nach Aktionen (Texte: page.notice.<key>)
const PUBLIC_NOTICES = ['proof', 'paid', 'payment_pending', 'payment_failed', 'by_invoice', 'changed', 'unchanged', 'person_cancelled', 'cancelled'];

/** Seite der Buchenden; auch für Aktionen anderer Module (z. B. Nachweis nachreichen) mit Fehlern */
async function renderBookingPage(req, res, { errors = {}, status = 200 } = {}) {
  const b = await byToken(req.params.token);
  const d = await service.details(b);
  // In der Sprache der Buchung, außer ?lang ist gesetzt
  const lang = i18n.pick(req.query.lang ? req.lang : b.lang);
  Object.assign(res.locals, require('../../lib/i18n-views').viewLocals(lang));
  const t = (await require('../events/events.service').tr.forLang([b.event_id], lang))[b.event_id];
  if (t && t.title) b.event_title = t.title;
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex');
  res.status(status).render('bookings/public/show', {
    title: `${i18n.t(lang, b.kind === 'request' ? 'booking.kind.request' : 'booking.kind.booking')} ${b.number}`,
    ...d, token: req.params.token, isNew: req.query.neu === '1', errors, salutationLabels: await service.salutationNames(lang),
    sections: await service.extensions.publicSections(b, d.participants, lang),
    order: await require('../orders/order.pages').ref(b, lang), manage: await manage.state(b, d.participants),
    receivedHints: b.status === 'received' ? await service.receivedHints(lang) : null,
    statuses: service.STATUSES, paymentStatuses: service.PAYMENT_STATUSES, paymentMethods: service.PAYMENT_METHODS,
    paymentVisible: service.paymentVisible(b),
    notice: PUBLIC_NOTICES.includes(req.query.notice) ? i18n.t(lang, `page.notice.${req.query.notice}`) : null,
    noticeWarn: req.query.notice === 'payment_failed',
  });
}

pub.get('/buchung/:token', asyncHandler((req, res) => renderBookingPage(req, res)));

/* Buchung verwalten (Buchende, soweit die Buchungsart es erlaubt) */

/** Formular „Person ändern“ (Buchende und Verwaltung). admin: { booking } für Pfade und Benachrichtigung */
async function renderEditPerson(req, res, b, { lang, admin = false, form = null, errors = {}, status = 200, ctx = null }) {
  ctx = ctx || await manage.editContext(b, req.params.pid, { lang, admin });
  if (!admin) {
    Object.assign(res.locals, require('../../lib/i18n-views').viewLocals(lang));
    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex');
  }
  const back = admin ? `/admin/bookings/${b.id}` : `/buchung/${req.params.token}`;
  res.status(status).render('bookings/edit_person', {
    title: `${i18n.t(lang, 'manage.edit_title')}: ${ctx.participant.first_name} ${ctx.participant.last_name}`,
    ctx, b, form: form || ctx.form, errors, admin, back, action: req.originalUrl.split('?')[0],
  });
}

const pageLang = (req, b) => i18n.pick(req.query.lang ? req.lang : b.lang);
const urlencoded = express.urlencoded({ extended: false, limit: '100kb' });

pub.get('/buchung/:token/personen/:pid', asyncHandler(async (req, res) => {
  const b = await byToken(req.params.token);
  const lang = pageLang(req, b);
  if (!(await manage.state(b)).can_edit) return res.redirect(303, `/buchung/${req.params.token}`);
  await renderEditPerson(req, res, b, { lang });
}));

pub.post('/buchung/:token/personen/:pid', urlencoded, asyncHandler(async (req, res) => {
  const b = await byToken(req.params.token);
  const lang = pageLang(req, b);
  const ctx = await manage.editContext(b, req.params.pid, { lang });
  try {
    const r = await manage.updateParticipant(b, req.params.pid, req.body, { by: 'booker', lang, ctx });
    res.redirect(303, `/buchung/${req.params.token}?notice=${r.changed ? 'changed' : 'unchanged'}`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderEditPerson(req, res, b, { lang, ctx, form: req.body, errors: err.errors, status: 422 });
  }
}));

/** Aktion auf der Seite der Buchenden; Fehler erscheinen oben auf der Seite */
const pubAction = (fn, notice) => [urlencoded, asyncHandler(async (req, res) => {
  const b = await byToken(req.params.token);
  try {
    await fn(b, req);
  } catch (err) {
    if (err instanceof ValidationError) return renderBookingPage(req, res, { errors: err.errors, status: 422 });
    throw err;
  }
  res.redirect(303, `/buchung/${req.params.token}?notice=${notice}`);
})];

pub.post('/buchung/:token/personen/:pid/stornieren', ...pubAction((b, req) => manage.cancelParticipant(b, req.params.pid, { by: 'booker', lang: pageLang(req, b) }), 'person_cancelled'));
pub.post('/buchung/:token/stornieren', ...pubAction((b, req) => manage.cancelByBooker(b, { lang: pageLang(req, b) }), 'cancelled'));

/* ---------- API ---------- */

const api = express.Router();
api.use(express.json({ limit: '200kb' }));

/** JSON oder multipart/form-data (Feld booking = JSON, dazu Dateien); Dateien nur bei multipart */
const jsonOrMultipart = (req, res, next) => (req.is('multipart/form-data') ? parseForm(req, res, next) : next());
function bookingJson(req) {
  if (!req.is('multipart/form-data')) return req.body && typeof req.body === 'object' ? req.body : {};
  try {
    const j = JSON.parse(String((req.body && req.body.booking) || '{}'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch (err) {
    throw new ValidationError({ booking: 'Das Feld booking enthält kein gültiges JSON.' });
  }
}

/**
 * POST /api/occurrences/:id/bookings
 * { booker: { salutation, first_name, last_name, email, phone, company, street, postal_code, city, country, vat_id, participates, price, requirements },
 *   participants: [{ salutation, first_name, last_name, email, price, requirements }], message, terms_accepted, privacy_accepted, payment, voucher_code, website }
 * Bei participant_mode quantity statt participants: quantity (ein Preis) oder tickets: [{ price, quantity }]
 * price: Schlüssel aus GET …/bookings/options (nur nötig, wenn es mehrere Preise gibt)
 * requirements (je Person, siehe options.requirements): { <key>: { confirmed: true, value: '…' } }
 * Dateien: multipart/form-data mit Feld booking (das JSON) und je Datei Feld file.<person>.<key>
 *   (person: self für die buchende Person, sonst Index in participants ab 0)
 * voucher_code: Gutschein- oder Rabattcode (nur wenn options.voucher true ist), ein Code je Buchung; Fehler unter errors.voucher_code
 * website: Falle für Bots (Feld im Formular unsichtbar lassen; gefüllt = abgelehnt)
 * lang: Sprache der Buchung (Mails, PDF); sonst ?lang, sonst Deutsch
 * Antwort: die Buchung, token (für GET /api/bookings/:token), url (Seite im Backend) und payment_url
 */
api.post('/:id/bookings', jsonOrMultipart, asyncHandler(async (req, res) => {
  try {
    if (req.uploadError) throw new ValidationError({ booking: req.uploadError });
    const json = bookingJson(req);
    // Sprache der Buchung: Feld lang im JSON oder ?lang
    const lang = json.lang != null ? String(json.lang) : req.lang;
    const r = await service.create(req.params.id, service.bodyFromJson(json), { source: 'api', json, files: req.files || [], lang, ip: req.ip });
    const b = await repo.findById(r.id);
    res.status(201).json({ data: { ...(await service.toApiFull(b, b.lang)), token: r.token, url: `/buchung/${r.token}`, page_url: service.pageUrl(r.token), payment_url: r.status === 'pending' ? `/buchung/${r.token}/bezahlen` : null } });
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    res.status(422).json({ error: 'validation', errors: err.errors });
  }
}));

/** Was beim Buchen gewählt bzw. angegeben werden muss: Preise, Zustimmung, Verfügbarkeit */
api.get('/:id/bookings/options', asyncHandler(async (req, res) => {
  const ctx = await service.formContext(req.params.id, { lang: req.lang });
  res.json({
    data: {
      mode: ctx.setting.mode, open: ctx.open, state: ctx.availability.state, seats_left: ctx.availability.seats_left,
      pricing_mode: ctx.pricing.mode, currency: config.currency,
      prices: ctx.pricing.options.map((o) => ({ key: o.key, label: o.label, amount: o.price.amount, total: o.price.total, unit: o.price.unit, tax_rate: o.price.tax_rate, is_from: !!o.price.is_from })),
      terms_url: ctx.termsUrl,
      // privacy_url gesetzt: privacy_accepted: true Pflicht
      privacy_url: ctx.privacyUrl,
      // conditional: nur nötig, wenn gewählte Zusätze etwas kosten (Termin selbst kostenlos), ebenso payment
      address_required: ctx.pricing.mode === 'prices',
      address_conditional: !!ctx.extraPaid,
      // Anreden (null = Modul aus, dann kein Feld salutation) und Pflichtangaben über Name und E-Mail hinaus
      salutations: ctx.salutations,
      required: ctx.required,
      max_participants: ctx.maxPerBooking,
      participant_mode: ctx.quantity ? 'quantity' : 'names', // quantity: statt participants nur quantity bzw. tickets senden
      // payment: Wert für das Feld payment (Anbieter oder invoice); null = keine Wahl, auf Rechnung
      // limit: Beträge darüber nur mit payment: 'invoice' (over invoice: gleich gebucht, request: zuerst Freigabe); note ist der Hinweis dazu
      payment: ctx.payment ? { invoice: ctx.payment.invoice, online: ctx.payment.online.map((p) => ({ key: p.key, label: p.label })), limit: limitToApi(ctx.payment.limit, req.lang) } : null,
      // true: Feld voucher_code (Gutschein- oder Rabattcode) möglich; vorab prüfen mit POST /api/vouchers/check
      voucher: !!ctx.acceptsVoucher,
      // true: Freigabe notwendig, die Buchung steht zuerst auf „received“ (eingegangen) und wird vom Team bestätigt
      approval: !!ctx.needsApproval,
      // Erweiterungen, z. B. requirements: was je Person abgefragt wird
      ...service.apiOptions(ctx, req.lang),
    },
  });
}));

/*
 * Anfrage ohne Termin: /api/events/:ref/requests (ref = Slug oder Id; nur wenn booking.event_request in /api/events)
 * GET  …/requests/options → was angegeben werden muss
 * POST …/requests { booker: { salutation, first_name, last_name, email, phone, company }, quantity, message, terms_accepted, privacy_accepted, website, lang }
 * POST …/requests/check, gleiche Angaben → { ready, errors, summary }: prüft nur, legt nichts an
 *   → 201 die Anfrage (wie GET /api/bookings/:token, occurrence: null) mit token und page_url; 422 { errors }
 */
const eventApi = express.Router();
eventApi.use(express.json({ limit: '50kb' }));

eventApi.get('/:ref/requests/options', asyncHandler(async (req, res) => {
  const ctx = await service.eventRequestContext(req.params.ref, { lang: req.lang });
  res.json({
    data: {
      event: { id: ctx.event.id, slug: ctx.event.slug, title: ctx.event.title },
      fields: {
        required: ['first_name', 'last_name', 'email', 'quantity', ...(ctx.required.salutation ? ['salutation'] : []), ...(ctx.required.company ? ['company'] : [])],
        optional: ['phone', 'message', ...(ctx.salutations && !ctx.required.salutation ? ['salutation'] : []), ...(ctx.required.company ? [] : ['company'])],
      },
      salutations: ctx.salutations,
      min_quantity: ctx.minQuantity, max_quantity: ctx.maxPerBooking, terms_url: ctx.termsUrl, privacy_url: ctx.privacyUrl,
    },
  });
}));

function eventRequestInput(req) {
  const json = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  return {
    lang: json.lang != null ? String(json.lang) : req.lang,
    body: service.bodyFromJson({ ...json, participants: [], quantity: json.quantity == null ? '' : json.quantity }),
  };
}

eventApi.post('/:ref/requests/check', asyncHandler(async (req, res) => {
  const { body, lang } = eventRequestInput(req);
  try {
    res.json({ data: await service.checkEventRequest(req.params.ref, body, { lang }) });
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    res.json({ data: { ready: false, errors: err.errors, summary: null } });
  }
}));

eventApi.post('/:ref/requests', asyncHandler(async (req, res) => {
  try {
    const { body, lang } = eventRequestInput(req);
    const r = await service.createEventRequest(req.params.ref, body, { source: 'api', lang });
    const b = await repo.findById(r.id);
    res.status(201).json({ data: { ...(await service.toApiFull(b, b.lang)), token: r.token, url: `/buchung/${r.token}`, page_url: service.pageUrl(r.token) } });
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    res.status(422).json({ error: 'validation', errors: err.errors });
  }
}));

/* Buchung über den geheimen Link (für Frontends): GET /api/bookings/:token, weitere Module hängen sich an */

const tokenApi = express.Router();
tokenApi.use(express.json({ limit: '50kb' }));

tokenApi.get('/:token', asyncHandler(async (req, res) => {
  const b = await byToken(req.params.token);
  res.set('Cache-Control', 'no-store');
  // Ohne ?lang in der Sprache der Buchung
  res.json({ data: await service.toApiFull(b, req.query.lang ? req.lang : b.lang) });
}));

/*
 * Buchung verwalten (was erlaubt ist: manage in GET /api/bookings/:token)
 * PATCH /api/bookings/:token/participants/:id { salutation, first_name, last_name, email, fields } (nur Angegebenes ändert sich)
 * POST  /api/bookings/:token/participants/:id/cancel
 * POST  /api/bookings/:token/cancel
 * → 200 die Buchung wie GET; 422 { errors } (errors.manage: nicht erlaubt bzw. Frist vorbei)
 */
const tokenAction = (fn) => asyncHandler(async (req, res) => {
  const b = await byToken(req.params.token);
  const lang = req.query.lang ? req.lang : b.lang;
  res.set('Cache-Control', 'no-store');
  try {
    await fn(b, req, i18n.pick(lang));
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return res.status(422).json({ error: 'validation', errors: err.errors });
  }
  res.json({ data: await service.toApiFull(await repo.findById(b.id), lang) });
});

// Fehler unter den Namen der API: first_name, last_name, email, salutation, fields (Antworten der Erweiterungen)
const API_ERROR_KEYS = { pe_first: 'first_name', pe_last: 'last_name', pe_email: 'email', pe_salutation: 'salutation', pe: 'fields' };

tokenApi.patch('/:token/participants/:pid', tokenAction(async (b, req, lang) => {
  const ctx = await manage.editContext(b, req.params.pid, { lang });
  try {
    await manage.updateParticipant(b, req.params.pid, manage.bodyFromJson(ctx, req.body), { by: 'booker', lang, ctx });
  } catch (err) {
    if (err instanceof ValidationError) err.errors = Object.fromEntries(Object.entries(err.errors).map(([k, v]) => [API_ERROR_KEYS[k] || k, v]));
    throw err;
  }
}));
tokenApi.post('/:token/participants/:pid/cancel', tokenAction((b, req, lang) => manage.cancelParticipant(b, req.params.pid, { by: 'booker', lang })));
tokenApi.post('/:token/cancel', tokenAction((b, req, lang) => manage.cancelByBooker(b, { lang })));

/* ---------- Verwaltung ---------- */

const admin = express.Router();

const NOTICES = {
  created: 'Buchung angelegt.', proof: 'Nachweis aktualisiert.', proof_entered: 'Nachweis erfasst und als geprüft markiert.', confirmed: 'Buchung bestätigt.', declined: 'Anfrage abgelehnt.', cancelled: 'Buchung storniert.',
  addons: 'Zusätze geändert.', payment: 'Zahlungsstatus geändert.', note: 'Notiz gespeichert.', payment_checked: 'Status beim Zahlungsanbieter abgefragt.', refund: 'Erstattung eingereiht, sie wird beim Anbieter ausgeführt.',
  message: 'Nachricht eingereiht.', person: 'Person geändert.', person_unchanged: 'Keine Änderung.', answers: 'Angaben zur Buchung gespeichert.', person_cancelled: 'Person storniert.', occurrence: 'Termin zugewiesen.', invoice: 'Rechnung erstellt.', invoice_cancelled: 'Rechnung storniert (Storno-Rechnung erstellt).', retry: 'Nachricht wird erneut versucht.', resent: 'Nachricht erneut eingereiht.',
};

/** „Person benachrichtigen“: nur wenn das Kästchen im Formular stand und abgehakt wurde, nicht benachrichtigen */
const notifyOf = (req) => (req.body.notify_present === '1' ? req.body.notify === '1' : true);

admin.get('/', asyncHandler(async (req, res) => {
  const status = service.STATUSES[req.query.status] ? req.query.status : null;
  const q = req.query.q ? String(req.query.q).trim().slice(0, 100) : null;
  const occurrenceId = req.query.occurrence ? String(req.query.occurrence) : null;
  const eventId = req.query.event ? String(req.query.event) : null;
  const withoutOccurrence = req.query.ohne_termin === '1';
  const bookings = await repo.list({ status, q, occurrenceId, eventId, withoutOccurrence });
  const openRequests = Object.values(await repo.openEventRequests()).reduce((s, n) => s + n, 0);
  res.render('bookings/admin/list', {
    title: 'Buchungen', bookings, counts: await repo.countByStatus(), status, q, query: req.query, withoutOccurrence, openRequests,
    statuses: service.STATUSES, paymentStatuses: service.PAYMENT_STATUSES,
    filterOccurrence: occurrenceId && bookings[0] ? bookings[0] : null,
  });
}));

/* Buchung in der Verwaltung anlegen: erst Termin wählen, dann dasselbe Formular wie öffentlich */

admin.get('/neu', asyncHandler(async (req, res) => {
  if (req.query.occurrence) return res.redirect(`/admin/bookings/neu/${encodeURIComponent(String(req.query.occurrence))}`);
  const occurrences = (await require('../events/occurrences.repository').list({ when: 'upcoming' })).filter((o) => o.status !== 'cancelled');
  res.render('bookings/admin/new', { title: 'Buchung anlegen', occurrences });
}));

async function renderAdminForm(req, res, ctx, { form, errors = {}, status = 200 }) {
  res.status(status).render('bookings/public/form', {
    title: `Buchung anlegen: ${ctx.occurrence.event_title}`, ctx, o: ctx.occurrence, form, errors, qtyField: service.qtyField,
  });
}

admin.get('/neu/:occurrenceId', asyncHandler(async (req, res) => {
  const ctx = await service.formContext(req.params.occurrenceId, { admin: true });
  await renderAdminForm(req, res, ctx, { form: { ...service.emptyForm(ctx), notify: '1' } });
}));

admin.post('/neu/:occurrenceId', parseForm, asyncHandler(async (req, res) => {
  try {
    if (req.uploadError) throw new ValidationError({ booking: req.uploadError });
    const r = await service.create(req.params.occurrenceId, req.body, {
      source: 'admin', files: req.files || [], user: req.user,
      allowOverbooking: req.body.overbook === '1', notify: req.body.notify === '1', note: String(req.body.internal_note || '').trim() || null,
    });
    res.redirect(303, `/admin/bookings/${r.id}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const ctx = await service.formContext(req.params.occurrenceId, { admin: true });
    await renderAdminForm(req, res, ctx, { form: service.echo(req.body), errors: err.errors, status: 422 });
  }
}));

/** Detailseite; auch für Aktionen anderer Module (z. B. Nachweis prüfen) mit Fehlern. id: Buchung */
async function renderDetail(req, res, { errors = {}, status = 200, id = req.params.id } = {}) {
  const b = await service.getOr404(id);
  const d = await service.details(b);
  // Abschnitte anderer Module nur mit deren Recht (z. B. Rechnungen, Online-Zahlungen); Felder beim Stornieren nur mit „bearbeiten“
  const access = require('../../lib/access');
  const sections = (await service.extensions.adminSections(b, d.participants)).filter((s) => access.can(req.user, s.name, 'read'));
  const cancelSections = ['pending', 'confirmed'].includes(b.status)
    ? (await service.extensions.cancelSections(b)).filter((s) => access.can(req.user, s.name, 'write')) : [];
  const assignable = ['requested', 'waitlisted'].includes(b.status) ? await service.assignableOccurrences(b) : [];
  res.status(status).render('bookings/admin/show', {
    title: `${b.kind === 'request' ? 'Anfrage' : 'Buchung'} ${b.number}`,
    ...d, errors, sections, cancelSections, assignable, salutationLabels: await service.salutationNames(),
    statuses: service.STATUSES, paymentStatuses: service.PAYMENT_STATUSES, paymentMethods: service.PAYMENT_METHODS,
    notice: NOTICES[req.query.notice] || null,
  });
}

admin.get('/:id', asyncHandler((req, res) => renderDetail(req, res)));
admin.use('/:id/addons', require('../orders/addons.routes')(renderDetail, (id) => `/admin/bookings/${id}`));

const action = (fn, notice) => asyncHandler(async (req, res) => {
  try {
    await fn(req);
  } catch (err) {
    if (err instanceof ValidationError) return renderDetail(req, res, { errors: err.errors, status: 422 });
    throw err;
  }
  res.redirect(`/admin/bookings/${req.params.id}?notice=${notice}`);
});

admin.post('/:id/confirm', action((req) => service.confirm(req.params.id, { allowOverbooking: req.body.overbook === '1', notify: notifyOf(req) }, req.user), 'confirmed'));
admin.post('/:id/decline', action((req) => service.decline(req.params.id, req.user, { notify: notifyOf(req) }), 'declined'));
admin.post('/:id/cancel', action((req) => service.cancel(req.params.id, req.user, { notify: notifyOf(req), body: req.body }), 'cancelled'));
admin.post('/:id/payment', action((req) => service.setPayment(req.params.id, String(req.body.payment_status || ''), req.user), 'payment'));
admin.post('/:id/occurrence', action((req) => service.assignOccurrence(req.params.id, String(req.body.occurrence_id || ''), req.user), 'occurrence'));
admin.post('/:id/note', action((req) => service.saveNote(req.params.id, req.body.internal_note, req.user), 'note'));

/* Personen ändern und stornieren */

admin.get('/:id/personen/:pid', asyncHandler(async (req, res) => {
  const b = await service.getOr404(req.params.id);
  await renderEditPerson(req, res, b, { lang: i18n.MAIN, admin: true, form: null });
}));

admin.post('/:id/personen/:pid', asyncHandler(async (req, res) => {
  const b = await service.getOr404(req.params.id);
  const ctx = await manage.editContext(b, req.params.pid, { admin: true });
  try {
    const r = await manage.updateParticipant(b, req.params.pid, req.body, { by: 'admin', user: req.user, lang: i18n.MAIN, notify: notifyOf(req), ctx });
    res.redirect(303, `/admin/bookings/${b.id}?notice=${r.changed ? 'person' : 'person_unchanged'}`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderEditPerson(req, res, b, { lang: i18n.MAIN, admin: true, ctx, form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.post('/:id/personen/:pid/cancel', action(async (req) => {
  const b = await service.getOr404(req.params.id);
  await manage.cancelParticipant(b, req.params.pid, { by: 'admin', user: req.user, lang: i18n.MAIN, notify: notifyOf(req) });
}, 'person_cancelled'));

/* ---------- Tickets (PDF) ---------- */

const sendTicketsPdf = (res, f) => {
  if (!f) throw new HttpError(404, 'Keine Tickets zu dieser Buchung');
  res.type('application/pdf').set('Cache-Control', 'private, no-store').set('X-Robots-Tag', 'noindex')
    .set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.filename)}`).send(f.content);
};
pub.get('/buchung/:token/tickets.pdf', asyncHandler(async (req, res) => {
  const b = await byToken(req.params.token);
  sendTicketsPdf(res, await tickets.pdfFile(b.id));
}));
admin.get('/:id/tickets.pdf', asyncHandler(async (req, res) => {
  const b = await service.getOr404(req.params.id);
  sendTicketsPdf(res, await tickets.pdfFile(b.id));
}));

module.exports = { pub, api, eventApi, tokenApi, admin, byToken, parseForm, jsonOrMultipart, renderBookingPage, renderAdminBooking: renderDetail };
