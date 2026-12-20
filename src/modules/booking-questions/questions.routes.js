// Verwaltung der Buchungsfragen (/admin/booking-questions). Auswahl je Veranstaltung im Formular der Veranstaltung.
const express = require('express');
const service = require('./questions.service');
const { asyncHandler, ValidationError, HttpError } = require('../../lib/errors');

const NOTICES = { created: 'Frage angelegt.', saved: 'Änderungen gespeichert.', deleted: 'Frage gelöscht.' };

const admin = express.Router();

admin.get('/', asyncHandler(async (req, res) => {
  const [rows, usage] = await Promise.all([service.list(), service.usage()]);
  const trs = await service.tr.allFor(rows.map((q) => q.id));
  res.render('booking-questions/admin/list', {
    title: 'Buchungsfragen', notice: NOTICES[req.query.notice] || null, types: service.TYPES, scopes: service.SCOPES,
    rows: rows.map((q) => ({ ...q, usage: usage[q.id] || { events: 0, answers: 0 }, langs: service.tr.status({ label: q.label, help: q.help }, trs[q.id]) })),
  });
}));

async function renderForm(res, { item = null, form = {}, errors = {}, status = 200, notice = null }) {
  const usage = item ? (await service.usage())[item.id] || { events: 0, answers: 0 } : { events: 0, answers: 0 };
  const stored = item ? await service.tr.of(item.id) : null;
  res.status(status).render('booking-questions/admin/form', {
    title: item ? item.label : 'Neue Buchungsfrage', item, form, errors, notice, usage,
    types: service.TYPES, scopes: service.SCOPES, editModes: service.EDIT_MODES, withOptions: service.WITH_OPTIONS,
    trForm: service.trFormOf(stored, form.tr_present === '1' ? form : null, item ? item.options : []),
  });
}

admin.get('/new', asyncHandler((req, res) => renderForm(res, { form: { scope: 'participant', field_type: 'text', edit_mode: 'booker' } })));

admin.post('/', asyncHandler(async (req, res) => {
  try {
    const id = await service.create(req.body, req.user);
    res.redirect(`/admin/booking-questions/${id}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(res, { form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.get('/:id', asyncHandler(async (req, res) => {
  const item = await service.getOr404(req.params.id);
  await renderForm(res, { item, form: service.toForm(item), notice: NOTICES[req.query.notice] || null });
}));

admin.post('/:id', asyncHandler(async (req, res) => {
  try {
    await service.update(req.params.id, req.body, req.user);
    res.redirect(`/admin/booking-questions/${req.params.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(res, { item: await service.getOr404(req.params.id), form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.post('/:id/delete', asyncHandler(async (req, res) => {
  try {
    await service.remove(req.params.id);
    res.redirect('/admin/booking-questions?notice=deleted');
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const item = await service.getOr404(req.params.id);
    await renderForm(res, { item, form: service.toForm(item), errors: err.errors, status: 422 });
  }
}));

/* ---------- Angaben zur Buchung ändern: /admin/bookings/:id/angaben (Recht der Buchungen) ---------- */

const bookingAnswers = express.Router();

async function bookingContext(id) {
  const b = await require('../bookings/bookings.service').getOr404(id);
  const data = await service.bookingEditData(b);
  if (!data) throw new HttpError(404, 'Diese Buchung hat keine Fragen je Buchung.');
  return { b, data };
}

function renderBookingAnswers(res, { b, data, form, errors = {}, status = 200 }) {
  res.status(status).render('booking-questions/admin/booking_answers', {
    title: `Angaben zur Buchung ${b.number}`, lang: require('../../lib/i18n').MAIN, booking: b, questions: data.booking, form, errors, editModes: service.EDIT_MODES,
  });
}

bookingAnswers.get('/:id/angaben', asyncHandler(async (req, res) => {
  const { b, data } = await bookingContext(req.params.id);
  renderBookingAnswers(res, { b, data, form: await service.bookingEditForm(b, data) });
}));

bookingAnswers.post('/:id/angaben', asyncHandler(async (req, res) => {
  const { b, data } = await bookingContext(req.params.id);
  try {
    const changed = await service.bookingEditSave(b, data, req.body, req.user);
    res.redirect(303, `/admin/bookings/${b.id}?notice=${changed ? 'answers' : 'person_unchanged'}`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    renderBookingAnswers(res, { b, data, form: req.body, errors: err.errors, status: 422 });
  }
}));

module.exports = { admin, bookingAnswers };
