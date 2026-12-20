const express = require('express');
const repo = require('./requirements.repository');
const service = require('./requirements.service');
const files = require('../files');
const { asyncHandler, ValidationError, HttpError } = require('../../lib/errors');

const NOTICES = {
  created: 'Voraussetzung angelegt.', saved: 'Änderungen gespeichert.', deleted: 'Voraussetzung gelöscht.', reviewed: 'Nachweis aktualisiert.', entered: 'Nachweis erfasst und als geprüft markiert.',
};

/* ---------- Verwaltung ---------- */

const admin = express.Router();

admin.get('/', asyncHandler(async (req, res) => {
  res.render('requirements/admin/list', {
    title: 'Voraussetzungen', openCounts: await repo.countOpen(),
    requirements: await (async () => {
      const list = await repo.list();
      const trs = await service.tr.allFor(list.map((r) => r.id));
      return list.map((r) => ({ ...r, langs: service.tr.status(r, trs[r.id]) }));
    })(),
    asksText: service.asksText, notice: NOTICES[req.query.notice] || null,
  });
}));

/* Nachweise (vor /:id, sonst passt „proofs“ als ID) */

async function renderProofs(req, res, { error = null, status = 200 } = {}) {
  const st = service.PROOF_STATUSES[req.query.status] && req.query.status !== 'approved' ? req.query.status : null;
  res.status(status).render('requirements/admin/proofs', {
    title: 'Nachweise', proofs: await repo.openProofs({ status: st }), counts: await repo.countOpen(), status: st,
    statuses: service.PROOF_STATUSES, notice: NOTICES[req.query.notice] || null, error,
  });
}

admin.get('/proofs', asyncHandler((req, res) => renderProofs(req, res)));

function makeReview(bookings) {
  return asyncHandler(async (req, res) => {
    const toList = req.body.back === 'list';
    let proof;
    try {
      proof = await service.review(req.params.id, String(req.body.action || ''), req.body.note, req.user);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      const p = await repo.findProof(req.params.id);
      if (toList || !bookings) return renderProofs(req, res, { error: Object.values(err.errors).join(' '), status: 422 });
      return bookings.renderAdminBooking(req, res, { errors: err.errors, status: 422, id: p.booking_id });
    }
    res.redirect(303, toList ? '/admin/requirements/proofs?notice=reviewed' : `/admin/bookings/${proof.booking_id}?notice=proof#nachweise`);
  });
}

/** Von der Redaktion erfassen (Formular mit Datei): zurück zur Liste (back=list) oder zur Buchung */
function makeEnter(bookings) {
  return asyncHandler(async (req, res) => {
    const toList = req.body.back === 'list';
    let proof;
    try {
      if (req.uploadError) throw new ValidationError({ upload: req.uploadError });
      proof = await service.enterProof(req.params.id, req.body, req.files || [], req.user);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      const p = await repo.findProof(req.params.id);
      if (toList || !p) return renderProofs(req, res, { error: Object.values(err.errors).join(' '), status: 422 });
      return bookings.renderAdminBooking(req, res, { errors: err.errors, status: 422, id: p.booking_id });
    }
    res.redirect(303, toList ? '/admin/requirements/proofs?notice=entered' : `/admin/bookings/${proof.booking_id}?notice=proof_entered#nachweise`);
  });
}

admin.get('/proofs/:id/file', asyncHandler(async (req, res) => {
  const p = await repo.findProof(req.params.id);
  if (!p || !p.file_id) throw new HttpError(404, 'Datei nicht gefunden');
  await files.sendFile(res, p.file_id);
}));

async function renderForm(res, { requirement = null, form = {}, errors = {}, status = 200, notice = null }) {
  // Nach einem Fehler stehen die Übersetzungen im Formular (tr_present), sonst gespeicherte
  const trForm = service.tr.form(requirement ? await service.tr.of(requirement.id) : null, form.tr_present === '1' ? form : null);
  res.status(status).render('requirements/admin/form', { title: requirement ? requirement.label : 'Neue Voraussetzung', requirement, form, errors, notice, trForm });
}

admin.get('/new', asyncHandler((req, res) => renderForm(res, { form: { ask_confirm: '1' } })));

admin.post('/', asyncHandler(async (req, res) => {
  try {
    const id = await service.create(req.body, req.user);
    res.redirect(`/admin/requirements/${id}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(res, { form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.get('/:id', asyncHandler(async (req, res) => {
  const r = await service.getOr404(req.params.id);
  await renderForm(res, { requirement: { ...r, usage: await repo.usage(r.id) }, form: service.toForm(r), notice: NOTICES[req.query.notice] || null });
}));

admin.post('/:id', asyncHandler(async (req, res) => {
  try {
    await service.update(req.params.id, req.body, req.user);
    res.redirect(`/admin/requirements/${req.params.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const r = await service.getOr404(req.params.id);
    await renderForm(res, { requirement: { ...r, usage: await repo.usage(r.id) }, form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.post('/:id/delete', asyncHandler(async (req, res) => {
  try {
    await service.remove(req.params.id);
    res.redirect('/admin/requirements?notice=deleted');
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const r = await service.getOr404(req.params.id);
    await renderForm(res, { requirement: { ...r, usage: await repo.usage(r.id) }, form: service.toForm(r), errors: err.errors, status: 422 });
  }
}));

/* ---------- Seite der Buchenden: Nachweise nachreichen ---------- */

function makePublic(bookings) {
  admin.post('/proofs/:id', makeReview(bookings));
  admin.post('/proofs/:id/enter', bookings.parseBookingForm, makeEnter(bookings));
  const pub = express.Router();

  pub.post('/buchung/:token/nachweise/:id', bookings.parseBookingForm, asyncHandler(async (req, res) => {
    const b = await bookings.bookingByToken(req.params.token);
    try {
      if (req.uploadError) throw new ValidationError({ upload: req.uploadError });
      await service.submitProof(b, req.params.id, req.body, req.files || []);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      return bookings.renderBookingPage(req, res, { errors: err.errors, status: 422 });
    }
    res.redirect(303, `/buchung/${req.params.token}?notice=proof#nachweise`);
  }));

  pub.get('/buchung/:token/nachweise/:id/datei', asyncHandler(async (req, res) => {
    const b = await bookings.bookingByToken(req.params.token);
    const p = await repo.findProof(req.params.id);
    if (!p || p.booking_id !== b.id || !p.file_id) throw new HttpError(404, 'Datei nicht gefunden');
    await files.sendFile(res, p.file_id);
  }));

  return pub;
}

/* ---------- API: Nachweis nachreichen über den geheimen Link ---------- */

/**
 * POST /api/bookings/:token/proofs/:id
 * JSON { confirmed: true, value: '…' } oder multipart/form-data mit Feldern confirmed (1), value und Datei im Feld file
 * → der Nachweis als JSON
 */
function makeApi(bookings) {
  const api = express.Router();
  api.use(express.json({ limit: '50kb' }));
  api.post('/:token/proofs/:id', bookings.jsonOrMultipart, asyncHandler(async (req, res) => {
    const b = await bookings.bookingByToken(req.params.token);
    const j = req.body && typeof req.body === 'object' ? req.body : {};
    const body = {
      proof_ok: j.confirmed === true || j.confirmed === '1' || j.confirmed === 'true' ? '1' : '',
      proof_value: j.value == null || typeof j.value === 'object' ? '' : String(j.value),
    };
    const filesIn = (req.files || []).map((f) => (f.fieldname === 'file' ? { ...f, fieldname: 'proof_file' } : f));
    try {
      if (req.uploadError) throw new ValidationError({ upload: req.uploadError });
      await service.submitProof(b, req.params.id, body, filesIn);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      return res.status(422).json({ error: 'validation', errors: err.errors });
    }
    res.json({ data: await service.proofApiIn(await repo.findProof(req.params.id), req.query.lang ? req.lang : b.lang) });
  }));
  return api;
}

module.exports = { admin, makePublic, makeApi };
