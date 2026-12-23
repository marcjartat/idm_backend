const express = require('express');
const { asyncHandler, ValidationError } = require('../../lib/errors');
const access = require('../../lib/access');
const auth = require('./auth');
const service = require('./users.service');

const noStore = (res) => {
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex');
};

/* ---------- Anmelden, Abmelden, Passwort ---------- */

const pub = express.Router();

const LOGIN_NOTICES = {
  out: 'Sie sind abgemeldet.',
  password: 'Ihr Passwort ist gespeichert. Bitte melden Sie sich an.',
  reset: 'Falls die Adresse bei uns bekannt ist, ist eine Mail mit einem Link unterwegs. Bitte schauen Sie auch im Spam-Ordner nach.',
};

function renderLogin(req, res, { form = {}, errors = {}, status = 200 } = {}) {
  noStore(res);
  res.status(status).render('users/login', {
    title: 'Anmelden', form, errors, next: service.safeNext(req.query.weiter || form.weiter), notice: LOGIN_NOTICES[req.query.notice] || null,
  });
}

pub.get('/anmelden', (req, res) => {
  if (req.user) return res.redirect(service.safeNext(req.query.weiter));
  renderLogin(req, res);
});

pub.post('/anmelden', asyncHandler(async (req, res) => {
  let user;
  try {
    user = await service.login(req.body, req.ip);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderLogin(req, res, { form: { email: req.body.email, weiter: req.body.weiter }, errors: err.errors, status: 422 });
  }
  if (req.sessionId) await auth.endSession(req, res);
  await auth.startSession(req, res, user);
  res.redirect(303, service.safeNext(req.body.weiter));
}));

pub.post('/abmelden', asyncHandler(async (req, res) => {
  await auth.endSession(req, res);
  res.redirect(303, '/anmelden?notice=out');
}));

pub.get('/passwort-vergessen', (req, res) => {
  noStore(res);
  res.render('users/forgot', { title: 'Passwort vergessen', form: {}, errors: {} });
});

pub.post('/passwort-vergessen', asyncHandler(async (req, res) => {
  try {
    await service.requestReset(req.body);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    noStore(res);
    return res.status(422).render('users/forgot', { title: 'Passwort vergessen', form: { email: req.body.email }, errors: err.errors });
  }
  res.redirect(303, '/anmelden?notice=reset');
}));

async function renderSetPassword(req, res, { errors = {}, status = 200 } = {}) {
  noStore(res);
  res.set('Referrer-Policy', 'no-referrer'); // das Token in der Adresse nicht weitergeben
  const info = await service.linkInfo(req.params.token);
  res.status(info ? status : 404).render('users/set-password', {
    title: info && info.token.purpose === 'invite' ? 'Passwort festlegen' : 'Neues Passwort', info, errors, minLength: require('./password').MIN_LENGTH,
  });
}

pub.get('/passwort/:token', asyncHandler((req, res) => renderSetPassword(req, res)));

pub.post('/passwort/:token', asyncHandler(async (req, res) => {
  try {
    await service.setPasswordWithLink(req.params.token, req.body);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderSetPassword(req, res, { errors: err.errors, status: 422 });
  }
  res.redirect(303, '/anmelden?notice=password');
}));

/* ---------- Eigenes Profil (alle Angemeldeten) ---------- */

const profile = express.Router();

async function renderProfile(req, res, { errors = {}, status = 200, notice = null } = {}) {
  noStore(res);
  res.status(status).render('users/profile', {
    title: 'Mein Konto', user: req.user, errors, notice, sessions: await service.sessionsOf(req.user.id), currentSession: req.sessionId,
    areas: access.list(), levels: access.LEVELS, minLength: require('./password').MIN_LENGTH,
  });
}

const PROFILE_NOTICES = { password: 'Passwort geändert. Ihre anderen Sitzungen wurden beendet.', sessions: 'Alle anderen Sitzungen wurden beendet.' };

profile.get('/', asyncHandler((req, res) => renderProfile(req, res, { notice: PROFILE_NOTICES[req.query.notice] || null })));

profile.post('/passwort', asyncHandler(async (req, res) => {
  try {
    await service.changePassword(req.user, req.body, req.sessionId);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderProfile(req, res, { errors: err.errors, status: 422 });
  }
  res.redirect(303, '/admin/profil?notice=password');
}));

profile.post('/sitzungen', asyncHandler(async (req, res) => {
  await require('./users.repository').deleteSessionsOf(req.user.id, req.sessionId);
  res.redirect(303, '/admin/profil?notice=sessions');
}));

/* Merkzettel in der Seitenleiste (public/js/note.js): nur der eigene */
const NOTE_MAX = 10000;

profile.get('/notiz', asyncHandler(async (req, res) => {
  noStore(res);
  res.json({ note: await require('./users.repository').noteOf(req.user.id) });
}));

profile.post('/notiz', asyncHandler(async (req, res) => {
  const note = String(req.body.note == null ? '' : req.body.note).replace(/\r\n?/g, '\n');
  if (note.length > NOTE_MAX) return res.status(422).json({ error: `Höchstens ${NOTE_MAX} Zeichen.` });
  await require('./users.repository').saveNote(req.user.id, note);
  res.json({ ok: true });
}));

/* ---------- Benutzer:innen verwalten (nur Admins, siehe requireAccess) ---------- */

const admin = express.Router();

const NOTICES = {
  created: 'Angelegt. Die Einladung zum Passwort-Festlegen ist per E-Mail unterwegs.',
  saved: 'Gespeichert.', activated: 'Konto aktiviert.', deactivated: 'Konto deaktiviert, alle Sitzungen beendet.',
  link: 'Link per E-Mail gesendet.', sessions: 'Alle Sitzungen beendet.', unlocked: 'Sperre aufgehoben.',
};

admin.get('/', asyncHandler(async (req, res) => {
  const users = await service.list();
  for (const u of users) u.permissions = u.is_admin ? {} : await service.permissions(u.id);
  noStore(res);
  res.render('users/admin/list', {
    title: 'Benutzer:innen', users, areas: access.list(), levels: access.LEVELS, notice: NOTICES[req.query.notice] || null, errors: {},
  });
}));

function renderForm(req, res, { user = null, form, errors = {}, status = 200, notice = null, extra = {} } = {}) {
  noStore(res);
  res.status(status).render('users/admin/form', {
    title: user ? `${user.name} bearbeiten` : 'Benutzer:in anlegen', user, form, errors, notice,
    areas: service.areasForForm(), levels: access.LEVELS, self: user && user.id === req.user.id, ...extra,
  });
}

const formOf = (u, perms) => ({
  name: u.name, email: u.email, is_admin: u.is_admin ? '1' : '',
  ...Object.fromEntries(Object.entries(perms).map(([a, l]) => [`perm_${a}`, l])),
});

admin.get('/neu', (req, res) => renderForm(req, res, { form: {} }));

admin.post('/neu', asyncHandler(async (req, res) => {
  let r;
  try {
    r = await service.createUser(req.body, req.user);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderForm(req, res, { form: req.body, errors: err.errors, status: 422 });
  }
  if (r.mailError) {
    // Mail ging nicht hinaus: Link einmalig anzeigen, damit er anders weitergegeben werden kann
    return renderForm(req, res, { user: r.user, form: formOf(r.user, await service.permissions(r.user.id)), extra: { link: r.link, mailError: r.mailError } });
  }
  res.redirect(303, `/admin/users/${r.user.id}?notice=created`);
}));

async function renderEdit(req, res, opts = {}) {
  const u = await service.getOr404(req.params.id);
  const perms = await service.permissions(u.id);
  return renderForm(req, res, {
    user: u, form: opts.form || formOf(u, perms), errors: opts.errors, status: opts.status, notice: opts.notice,
    extra: { sessions: await service.sessionsOf(u.id), invite: await require('./users.repository').openInvite(u.id), ...(opts.extra || {}) },
  });
}

admin.get('/:id', asyncHandler((req, res) => renderEdit(req, res, { notice: NOTICES[req.query.notice] || null })));

admin.post('/:id', asyncHandler(async (req, res) => {
  try {
    await service.updateUser(req.params.id, req.body, req.user);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderEdit(req, res, { form: req.body, errors: err.errors, status: 422 });
  }
  res.redirect(303, `/admin/users/${req.params.id}?notice=saved`);
}));

/** Kleine Aktionen auf der Bearbeiten-Seite */
const action = (fn, notice) => asyncHandler(async (req, res) => {
  let extra = null;
  try {
    extra = await fn(req);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderEdit(req, res, { errors: err.errors, status: 422 });
  }
  if (extra && extra.mailError) return renderEdit(req, res, { extra: { link: extra.link, mailError: extra.mailError } });
  res.redirect(303, `/admin/users/${req.params.id}?notice=${notice}`);
});

admin.post('/:id/deaktivieren', action((req) => service.setActive(req.params.id, false, req.user), 'deactivated'));
admin.post('/:id/aktivieren', action((req) => service.setActive(req.params.id, true, req.user), 'activated'));
admin.post('/:id/link', action((req) => service.sendLink(req.params.id), 'link'));
admin.post('/:id/sitzungen', action((req) => service.endSessions(req.params.id), 'sessions'));
admin.post('/:id/entsperren', action((req) => service.unlock(req.params.id), 'unlocked'));

module.exports = { pub, profile, admin };
