const express = require('express');
const multer = require('multer');
const config = require('../../config');
const outbox = require('../../lib/outbox');
const mailer = require('../../lib/mailer');
const { asyncHandler, ValidationError, HttpError } = require('../../lib/errors');
const service = require('./messages.service');
const { byKey } = require('./templates');
const i18n = require('../../lib/i18n');

const upload = multer({ storage: multer.memoryStorage(), defParamCharset: 'utf8', limits: { fileSize: config.maxUploadBytes, files: 1 } });
const uploadLogo = (req, res, next) => upload.single('logo')(req, res, (err) => {
  if (err) req.uploadError = err.code === 'LIMIT_FILE_SIZE' ? `Die Datei ist größer als ${Math.round(config.maxUploadBytes / 1024 / 1024)} MB.` : 'Der Upload ist fehlgeschlagen.';
  req.body = req.body || {};
  next();
});

const sendPdf = (res, f, { download = false } = {}) => {
  res.type('application/pdf');
  res.set('Cache-Control', 'private, no-store');
  res.set('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(f.filename)}`);
  res.send(f.content);
};

/* ---------- Verwaltung ---------- */

const admin = express.Router();

const NOTICES = {
  saved: 'Vorlage gespeichert.', reset: 'Vorlage auf den Standardtext zurückgesetzt.', settings: 'Einstellungen gespeichert.',
  test: 'Testnachricht verschickt.', retry: 'Wird erneut versucht.', resent: 'Nachricht erneut eingereiht.', sent: 'Nachricht eingereiht.',
};

/** Verweis auf Buchung, Raumanfrage … je Eintrag (link: { label, url } oder null) */
const withLinks = (entries) => Promise.all(entries.map(async (e) => ({ ...e, link: await outbox.refLink(e) })));

/* Startseite: Versandprotokoll */
admin.get('/', asyncHandler(async (req, res) => {
  const status = outbox.STATUSES[req.query.status] ? req.query.status : null;
  res.render('messages/admin/outbox', {
    title: 'Versandprotokoll', entries: await withLinks(await outbox.list({ status, channel: 'email' })), counts: await outbox.countByStatus(),
    status, statuses: outbox.STATUSES, labels: Object.fromEntries(Object.values(byKey).map((t) => [t.key, t.label])),
    transport: mailer.describe(), sender: await service.getSettings(), notice: NOTICES[req.query.notice] || null,
  });
}));

admin.get('/templates', asyncHandler(async (req, res) => {
  res.render('messages/admin/list', {
    title: 'Vorlagen', templates: await service.listTemplates(), trStates: await service.translationStates(), sender: await service.getSettings(),
  });
}));

/** Sprache, in der die Vorlage bearbeitet wird (?sprache=en); Standard Deutsch */
const editLang = (req) => i18n.pick(req.query.sprache);

async function renderTemplate(req, res, { form = null, errors = {}, status = 200, preview = null } = {}) {
  const lang = editLang(req);
  const tpl = await service.getTemplateIn(req.params.key, lang);
  const own = lang === i18n.MAIN ? service.toForm(tpl) : { subject: tpl.text.subject, body: tpl.text.body };
  res.status(status).render('messages/admin/template', {
    title: tpl.label, tpl, form: form || own, errors, editor: true,
    langs: service.translatable(tpl) ? i18n.active() : [],
    placeholders: await service.allPlaceholdersFor(tpl.key),
    preview: preview || await service.preview(tpl.key, form, tpl.lang),
    notice: NOTICES[req.query.notice] || null,
  });
}

admin.get('/templates/:key', asyncHandler((req, res) => renderTemplate(req, res)));

admin.post('/templates/:key', asyncHandler(async (req, res) => {
  if (req.body.action === 'preview') return renderTemplate(req, res, { form: req.body });
  const lang = editLang(req);
  const q = lang === i18n.MAIN ? '' : `sprache=${lang}&`;
  try {
    if (lang === i18n.MAIN) await service.saveTemplate(req.params.key, req.body, req.user);
    else await service.saveTemplateTranslation(req.params.key, lang, req.body, req.user);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderTemplate(req, res, { form: req.body, errors: err.errors, status: 422 });
  }
  res.redirect(`/admin/messages/templates/${req.params.key}?${q}notice=saved`);
}));

admin.post('/templates/:key/reset', asyncHandler(async (req, res) => {
  const lang = editLang(req);
  if (lang === i18n.MAIN) await service.resetTemplate(req.params.key);
  else await service.resetTemplateTranslation(req.params.key, lang);
  res.redirect(`/admin/messages/templates/${req.params.key}?${lang === i18n.MAIN ? '' : `sprache=${lang}&`}notice=reset`);
}));

async function renderSettings(req, res, { form = null, errors = {}, status = 200 } = {}) {
  const s = await service.getSettings();
  res.status(status).render('messages/admin/settings', {
    title: 'Absender und Layout', sender: s, form: form || service.settingsToForm(s), errors, editor: true,
    transport: mailer.describe(), notice: NOTICES[req.query.notice] || null,
  });
}

admin.get('/settings', asyncHandler((req, res) => renderSettings(req, res)));

admin.post('/settings', uploadLogo, asyncHandler(async (req, res) => {
  try {
    if (req.uploadError) throw new ValidationError({ logo: req.uploadError });
    await service.saveSettings(req.body, req.file, req.user);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderSettings(req, res, { form: req.body, errors: err.errors, status: 422 });
  }
  res.redirect('/admin/messages/settings?notice=settings');
}));

admin.post('/settings/test', asyncHandler(async (req, res) => {
  try {
    await service.sendTest(req.body.test_to);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderSettings(req, res, { errors: err.errors, status: 422 });
  }
  res.redirect('/admin/messages/settings?notice=test');
}));

// Frühere Adresse des Versandprotokolls (Lesezeichen)
admin.get('/outbox', (req, res) => res.redirect(`/admin/messages${outbox.STATUSES[req.query.status] ? `?status=${req.query.status}` : ''}`));

admin.get('/outbox/:id', asyncHandler(async (req, res) => {
  const entry = await outbox.findById(req.params.id);
  if (!entry || entry.channel !== 'email') throw new HttpError(404, 'Nachricht nicht gefunden');
  res.render('messages/admin/message', {
    title: entry.payload.subject, entry, link: await outbox.refLink(entry), statuses: outbox.STATUSES, maxAttempts: outbox.MAX_ATTEMPTS,
    label: byKey[entry.label] ? byKey[entry.label].label : entry.label, notice: NOTICES[req.query.notice] || null,
    html: await service.viewHtml(entry.payload), attachments: service.attachmentLabels(entry.payload),
  });
}));

/** Zurück zur Buchung, wenn die Aktion dort ausgelöst wurde */
const back = (req, entry, notice) => (req.body.back === 'booking' && entry.ref_type === 'booking'
  ? `/admin/bookings/${entry.ref_id}?notice=${notice}#nachrichten` : `/admin/messages/outbox/${entry.id}?notice=${notice}`);

admin.post('/outbox/:id/retry', asyncHandler(async (req, res) => {
  const entry = await outbox.findById(req.params.id);
  if (!entry) throw new HttpError(404, 'Nachricht nicht gefunden');
  await outbox.retry(entry.id);
  res.redirect(back(req, entry, 'retry'));
}));

admin.post('/outbox/:id/resend', asyncHandler(async (req, res) => {
  const entry = await outbox.findById(req.params.id);
  if (!entry) throw new HttpError(404, 'Nachricht nicht gefunden');
  const id = await outbox.resend(entry.id, req.user.id);
  res.redirect(req.body.back === 'booking' ? back(req, entry, 'resent') : `/admin/messages/outbox/${id}?notice=resent`);
}));

/* ---------- Zu Buchungen (nur mit dem Buchungsmodul) ---------- */

/** bookings: das Buchungsmodul → { admin, pub } */
function forBookings(bookings) {
  const mails = require('./booking-messages');
  const adminBookings = express.Router();
  adminBookings.get('/bookings/:id/pdf', asyncHandler(async (req, res) => {
    sendPdf(res, await mails.bookingPdf(req.params.id));
  }));

  /** Nachricht zu einer Buchung von Hand senden (Vorlage wählen) */
  adminBookings.post('/bookings/:id/send', asyncHandler(async (req, res) => {
    const key = String(req.body.template || '');
    if (!mails.manualKeys(key)) throw new HttpError(400, 'Unbekannte Vorlage');
    await mails.queueForBooking(key, req.params.id, { userId: req.user.id, force: true });
    res.redirect(`/admin/bookings/${req.params.id}?notice=message#nachrichten`);
  }));

  /** PDF über den geheimen Link der Buchung */
  const pub = express.Router();
  pub.get('/buchung/:token/pdf', asyncHandler(async (req, res) => {
    const b = await bookings.bookingByToken(req.params.token);
    res.set('X-Robots-Tag', 'noindex');
    sendPdf(res, await mails.bookingPdf(b.id), { download: req.query.download === '1' });
  }));
  return { admin: adminBookings, pub };
}

module.exports = { admin, forBookings };
