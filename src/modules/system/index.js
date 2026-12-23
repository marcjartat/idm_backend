const path = require('path');
const express = require('express');
const modules = require('../../lib/modules');
const { asyncHandler, ValidationError, HttpError } = require('../../lib/errors');

// Kernmodul: Verwaltung der Instanz. Ein- und Ausschalten optionaler Module, Mailversand.
const router = express.Router();

function render(res, { notice = null, error = null, status = 200 } = {}) {
  const all = modules.list();
  res.status(status).render('system/modules', {
    title: 'Module',
    core: all.filter((m) => !m.optional),
    optional: all.filter((m) => m.optional),
    labels: Object.fromEntries(all.map((m) => [m.name, m.label])),
    notice,
    error,
  });
}

router.get('/', (req, res) => {
  const notice = { on: 'Modul eingeschaltet.', off: 'Modul ausgeschaltet. Gespeicherte Daten bleiben erhalten.' }[req.query.notice];
  render(res, { notice: notice || null });
});

router.post('/:name', asyncHandler(async (req, res) => {
  const enabled = req.body.enabled === '1';
  try {
    await modules.setEnabled(req.params.name, enabled, req.user.id);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return render(res, { error: err.errors.module, status: 422 });
  }
  res.redirect(`/admin/modules?notice=${enabled ? 'on' : 'off'}`);
}));

/* ---------- Mailversand (nur Admins: /admin/mail gehört zu keinem Bereich) ---------- */

const mail = require('./mail.service');
const mailRouter = express.Router();
// Zusätzlich zur allgemeinen Regel: nur Admins, auch falls später ein Bereich mit passendem Präfix dazukommt
mailRouter.use((req, res, next) => next(req.user && req.user.is_admin ? undefined : new HttpError(403, 'Den Mailversand dürfen nur Admins einstellen.')));

const MAIL_NOTICES = { saved: 'Mailversand gespeichert. Neue Mails gehen ab jetzt so hinaus.', env: 'Zurück auf die Konfiguration (.env).' };

async function renderMail(req, res, { form = null, errors = {}, result = null, testTo = null, status = 200 } = {}) {
  const o = await mail.overview();
  res.status(status).render('system/mail', {
    title: 'Mailversand', o, form: form || mail.toForm(o.row), errors, result,
    testTo: testTo != null ? testTo : (req.user && req.user.email) || '',
    transports: mail.TRANSPORTS, security: mail.SECURITY, presets: mail.PRESETS, expiryWarnDays: mail.EXPIRY_WARN_DAYS,
    notice: MAIL_NOTICES[req.query.notice] || null,
  });
}

mailRouter.get('/', asyncHandler((req, res) => {
  res.set('Cache-Control', 'no-store');
  return renderMail(req, res);
}));

mailRouter.post('/', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const form = { ...req.body, smtp_pass: '', graph_secret: '' }; // Passwort und Geheimnis nie zurück ins Formular
  const action = ['verify', 'test'].includes(req.body.action) ? req.body.action : 'save';
  try {
    if (action === 'save') {
      await mail.save(req.body, req.user);
      return res.redirect('/admin/mail?notice=saved');
    }
    const result = await mail.test(req.body, action === 'test' ? req.body.test_to || '' : null);
    return renderMail(req, res, { form, result, testTo: req.body.test_to });
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderMail(req, res, { form, errors: err.errors, testTo: req.body.test_to, status: 422 });
  }
}));

mailRouter.post('/env', asyncHandler(async (req, res) => {
  await mail.useEnv(req.user);
  res.redirect('/admin/mail?notice=env');
}));

/* ---------- Daten zurücksetzen (nur Admins) ---------- */

const reset = require('../../lib/reset');
const resetRouter = express.Router();
resetRouter.use((req, res, next) => next(req.user && req.user.is_admin ? undefined : new HttpError(403, 'Daten zurücksetzen dürfen nur Admins.')));

async function renderReset(res, { result = null, error = null, checked = null, status = 200 } = {}) {
  const parts = await reset.overview();
  res.status(status).render('system/reset', {
    title: 'Daten zurücksetzen', parts, result, error,
    checked: checked || parts.filter((p) => p.optional && p.default).map((p) => p.key),
  });
}

resetRouter.get('/', asyncHandler((req, res) => renderReset(res)));

resetRouter.post('/', asyncHandler(async (req, res) => {
  const keys = [].concat(req.body.parts || []).map(String);
  if (String(req.body.confirm || '').trim() !== 'LÖSCHEN') {
    return renderReset(res, { error: 'Bitte zum Bestätigen LÖSCHEN eingeben.', checked: keys, status: 422 });
  }
  const result = await reset.run(keys);
  console.log(`Daten zurückgesetzt von ${req.user.email}: ${result.parts.map((p) => `${p.key}=${p.count}`).join(', ')}`);
  return renderReset(res, { result });
}));

module.exports = {
  name: 'system',
  label: 'System',
  description: 'Verwaltung dieser Instanz, z. B. welche Module aktiv sind.',
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    app.use('/api/config', require('./config.routes'));
    app.use('/admin/modules', router);
    app.use('/admin/mail', mailRouter);
    app.use('/admin/reset', resetRouter);
    // Leitfaden für die Redaktion, für alle Angemeldeten (users/auth ALWAYS)
    app.get('/admin/hilfe', (req, res) => res.render('system/help', { title: 'Hilfe' }));
    modules.onLoad(() => mail.load());
    app.locals.adminNotices.push(mail.expiryNotice);
    app.locals.nav.push({ href: '/admin/modules', label: 'Module', order: 70, group: 'settings' }, { href: '/admin/mail', label: 'Mailversand', order: 71, group: 'settings' }, { href: '/admin/reset', label: 'Daten zurücksetzen', order: 99, group: 'settings' });
  },
};
