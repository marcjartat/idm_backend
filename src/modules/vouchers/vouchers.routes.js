const express = require('express');
const config = require('../../config');
const i18n = require('../../lib/i18n');
const modules = require('../../lib/modules');
const { text } = require('../../lib/input');
const { asyncHandler, ValidationError } = require('../../lib/errors');
const service = require('./vouchers.service');
const mail = require('./voucher-mail');

/* ---------- Verwaltung ---------- */

const admin = express.Router();

const NOTICES = {
  created: 'Gutschein angelegt.', created_many: 'Gutscheine angelegt.', saved: 'Änderungen gespeichert.', adjusted: 'Guthaben korrigiert.',
  blocked: 'Code gesperrt.', unblocked: 'Code wieder freigegeben.', deleted: 'Gutschein gelöscht.', sent: 'Mail eingereiht, sie wird gleich verschickt.',
  settings: 'Einstellungen gespeichert.',
};

/** Filter der Liste aus der Abfrage */
function filterOf(query) {
  const kind = service.KINDS[query.art] ? query.art : null;
  const state = ['active', 'expired', 'used_up', 'blocked'].includes(query.zustand) ? query.zustand : null;
  const q = text(query.q) ? text(query.q).slice(0, 100) : null;
  const batch = text(query.serie) ? text(query.serie).slice(0, 100) : null;
  return { kind, state, q, batch };
}

async function listRows(query) {
  const f = filterOf(query);
  const day = require('../../lib/time').todayIn(config.timezone);
  const rows = await service.list({ ...f, today: day, limit: query.format === 'csv' ? 100000 : 500 });
  return { f, rows: rows.map((v) => ({ ...v, state: service.stateOf(v, v.uses, day) })) };
}

admin.get('/', asyncHandler(async (req, res) => {
  const { f, rows } = await listRows(req.query);
  res.render('vouchers/admin/list', {
    title: 'Gutscheine', rows, filter: f, query: req.query, batches: await service.batches(),
    kinds: service.KINDS, states: service.STATES, valueText: service.valueText, notice: NOTICES[req.query.notice] || null,
  });
}));

admin.get('/export.csv', asyncHandler(async (req, res) => {
  const { rows } = await listRows({ ...req.query, format: 'csv' });
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="gutscheine-${require('../../lib/time').todayIn(config.timezone)}.csv"`);
  res.send(service.exportCsv(rows));
}));

/* Einstellungen */

admin.get('/settings', asyncHandler(async (req, res) => {
  const s = await service.getSettings();
  res.render('vouchers/admin/settings', {
    title: 'Gutscheine: Einstellungen', errors: {}, notice: NOTICES[req.query.notice] || null,
    form: { valid_years: s.valid_years == null ? '' : String(s.valid_years), extend_days: s.extend_days == null ? '' : String(s.extend_days), redeem_url: s.redeem_url || '', pdf_note: s.pdf_note || '' },
  });
}));

admin.post('/settings', asyncHandler(async (req, res) => {
  try {
    await service.saveSettings(req.body, req.user);
    res.redirect('/admin/vouchers/settings?notice=settings');
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    res.status(422).render('vouchers/admin/settings', { title: 'Gutscheine: Einstellungen', errors: err.errors, notice: null, form: req.body });
  }
}));

/* Anlegen und ändern */

async function renderForm(res, { voucher = null, form, errors = {}, status = 200 }) {
  res.status(status).render('vouchers/admin/form', {
    title: voucher ? `${service.KINDS[voucher.kind]} ${voucher.code}` : `Neu: ${service.KINDS[form.kind] || 'Gutschein'}`,
    voucher, form, errors, kinds: service.KINDS, scopeOptions: await service.scopeOptions(),
    languages: i18n.all().filter((l) => l.is_active), currency: config.currency,
  });
}

admin.get('/new', asyncHandler(async (req, res) => renderForm(res, { form: await service.emptyForm(req.query.art) })));

admin.post('/', asyncHandler(async (req, res) => {
  try {
    const r = await service.create(req.body, req.user);
    if (r.count > 1) return res.redirect(`/admin/vouchers?serie=${encodeURIComponent(r.batch)}&notice=created_many`);
    res.redirect(`/admin/vouchers/${r.id}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(res, { form: { ...req.body, scope_events: [].concat(req.body.scope_events || []), scope_categories: [].concat(req.body.scope_categories || []) }, errors: err.errors, status: 422 });
  }
}));

/** Detailseite; errors z. B. von Korrektur, Sperren, Löschen, Versand */
async function renderShow(req, res, { errors = {}, status = 200, sendForm = null } = {}) {
  const d = await service.details(req.params.id);
  const v = d.voucher;
  const opts = await service.scopeOptions();
  const scopeLabels = {
    events: opts.events.filter((o) => d.scopes.event.includes(o.value)).map((o) => o.label),
    categories: opts.categories.filter((o) => d.scopes.category.includes(o.value)).map((o) => o.label),
  };
  res.status(status).render('vouchers/admin/show', {
    title: `${service.KINDS[v.kind]} ${v.code}`, ...d, scopeLabels, errors, notice: NOTICES[req.query.notice] || null,
    kinds: service.KINDS, states: service.STATES, txTypes: service.TX_TYPES, valueText: service.valueText, percentText: service.percentText,
    canSend: mail.canSend(), sendForm: sendForm || await mail.defaults(v), sent: mail.canSend() ? await mail.sentList(v.id) : [],
    language: i18n.all().find((l) => l.code === v.lang),
  });
}

admin.get('/:id', asyncHandler((req, res) => renderShow(req, res)));

admin.get('/:id/edit', asyncHandler(async (req, res) => {
  const voucher = await service.getOr404(req.params.id);
  await renderForm(res, { voucher, form: await service.toForm(voucher) });
}));

admin.post('/:id', asyncHandler(async (req, res) => {
  const voucher = await service.getOr404(req.params.id);
  try {
    await service.update(voucher.id, req.body, req.user);
    res.redirect(`/admin/vouchers/${voucher.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(res, { voucher, form: { ...req.body, kind: voucher.kind, code: voucher.code, scope_events: [].concat(req.body.scope_events || []), scope_categories: [].concat(req.body.scope_categories || []) }, errors: err.errors, status: 422 });
  }
}));

const action = (fn, notice) => asyncHandler(async (req, res) => {
  try {
    await fn(req);
  } catch (err) {
    if (err instanceof ValidationError) return renderShow(req, res, { errors: err.errors, status: 422 });
    throw err;
  }
  res.redirect(`/admin/vouchers/${req.params.id}?notice=${notice}`);
});

admin.post('/:id/adjust', action((req) => service.adjust(req.params.id, req.body, req.user), 'adjusted'));
admin.post('/:id/block', action((req) => service.setBlocked(req.params.id, true, req.user), 'blocked'));
admin.post('/:id/unblock', action((req) => service.setBlocked(req.params.id, false, req.user), 'unblocked'));

admin.post('/:id/delete', asyncHandler(async (req, res) => {
  try {
    await service.remove(req.params.id);
  } catch (err) {
    if (err instanceof ValidationError) return renderShow(req, res, { errors: err.errors, status: 422 });
    throw err;
  }
  res.redirect('/admin/vouchers?notice=deleted');
}));

admin.get('/:id/pdf', asyncHandler(async (req, res) => {
  await service.getOr404(req.params.id);
  const f = await mail.pdfFile(req.params.id);
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${f.filename}"`);
  res.send(f.content);
}));

admin.post('/:id/send', asyncHandler(async (req, res) => {
  await service.getOr404(req.params.id);
  try {
    await mail.send(req.params.id, req.body, req.user);
  } catch (err) {
    if (err instanceof ValidationError) return renderShow(req, res, { errors: err.errors, status: 422, sendForm: req.body });
    throw err;
  }
  res.redirect(`/admin/vouchers/${req.params.id}?notice=sent`);
}));

/* ---------- API ---------- */

/*
 * POST /api/vouchers/check { code, occurrence_id, email, amount }
 * Prüft einen Code vor dem Buchen, ohne ihn einzulösen. occurrence_id: Termin (für Einschränkungen auf
 * Veranstaltungen), email: buchende Person (Rabattcode je E-Mail), amount: Summe des Warenkorbs in Cent (Mindestbetrag,
 * Vorschau des Rabatts bzw. des angerechneten Guthabens). Alles außer code ist optional; geprüft wird beim Buchen erneut.
 * → 200 { data: { code, kind, ... } } oder 422 { error: 'validation', errors: { voucher_code } }
 */
const api = express.Router();
api.use(express.json({ limit: '10kb' }));

api.post('/check', asyncHandler(async (req, res) => {
  const j = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const s = (v) => (v == null || typeof v === 'object' ? '' : String(v));
  const lang = req.lang;
  res.set('Cache-Control', 'no-store');
  try {
    const code = text(s(j.code));
    if (!code) throw new ValidationError({ voucher_code: i18n.t(lang, 'voucher.err.invalid') });
    let eventId = null;
    if (j.occurrence_id) {
      const o = await require('../events/occurrences.repository').findById(s(j.occurrence_id));
      if (!o || o.event_status !== 'published' || !['published', 'cancelled'].includes(o.status)) throw new ValidationError({ occurrence_id: 'Termin nicht gefunden.' });
      eventId = o.event_id;
    }
    const amount = j.amount != null && /^\d{1,9}$/.test(s(j.amount)) ? Number(s(j.amount)) : null;
    const email = text(s(j.email)) || null;
    const v = await service.check(code, { email, eventId, total: amount, lang, ip: req.ip });
    const out = { code: v.code, kind: v.kind, valid_from: v.valid_from || null, valid_until: v.valid_until || null };
    if (v.kind === 'value') {
      Object.assign(out, { balance: v.balance_cents, applies: amount == null ? null : Math.min(v.balance_cents, amount) });
    } else {
      const scopes = await require('./vouchers.repository').scopes(v.id);
      Object.assign(out, {
        discount_percent: v.discount_percent, discount_amount: v.discount_cents, min_total: v.min_total_cents || null,
        discount: amount == null ? null : service.discountFor(v, amount),
        // Nur für bestimmte Veranstaltungen: ohne occurrence_id ungeprüft
        restricted: !eventId && (scopes.event.length > 0 || scopes.category.length > 0),
      });
    }
    out.text = i18n.t(lang, v.kind === 'value' ? 'voucher.check.value' : 'voucher.check.discount', {
      amount: require('../bookings/bookings.service').money(v.kind === 'value' ? v.balance_cents : v.discount_cents || 0, lang),
      percent: v.discount_percent == null ? '' : service.percentText(v.discount_percent, lang),
      value: service.valueText(v, lang),
    });
    res.json({ data: out });
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    res.status(422).json({ error: 'validation', errors: err.errors });
  }
}));

module.exports = { admin, api, enabled: () => modules.isEnabled('vouchers') };
