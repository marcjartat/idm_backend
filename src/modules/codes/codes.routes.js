const express = require('express');
const codes = require('../../lib/codes');
const access = require('../../lib/access');
const i18n = require('../../lib/i18n');
const { withTransaction } = require('../../db/pool');
const { asyncHandler, HttpError } = require('../../lib/errors');

const pub = express.Router();

// Ergebnis eines Scans für die Anzeige: ok = grün, warn = gelb, error = rot
const RESULT_LOOK = { ok: 'ok', repeat: 'warn', refused: 'error', revoked: 'error', expired: 'error', not_yet: 'error' };
const STATE_TEXT = { revoked: 'Dieser Code ist gesperrt', not_yet: 'Dieser Code gilt noch nicht', expired: 'Dieser Code ist abgelaufen' };

/** Darf user die Aktion auslösen? */
const mayRun = (user, a) => !!user && (!a.area || access.can(user, a.area, 'write'));

async function load(token) {
  const code = await codes.byToken(token);
  if (!code) throw new HttpError(404, 'Code nicht gefunden');
  return { code, a: codes.action(code.action) };
}

pub.get('/:token/qr.svg', asyncHandler(async (req, res) => {
  const code = await codes.byToken(req.params.token);
  if (!code) throw new HttpError(404, 'Code nicht gefunden');
  res.set('Cache-Control', 'private, max-age=86400').type('image/svg+xml').send(await codes.qrSvg(code.token));
}));

pub.get('/:token/qr.png', asyncHandler(async (req, res) => {
  const code = await codes.byToken(req.params.token);
  if (!code) throw new HttpError(404, 'Code nicht gefunden');
  const width = Math.min(1000, Math.max(100, Number(req.query.w) || 300));
  res.set('Cache-Control', 'private, max-age=86400').type('image/png').send(await codes.qrPng(code.token, width));
}));

pub.get('/:token', asyncHandler(async (req, res) => {
  const token = req.params.token;
  const code = await codes.byToken(token);
  const lang = i18n.pick(req.lang);
  res.set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex');
  if (!code) {
    return res.status(404).render('codes/scan', { title: i18n.t(lang, 'code.unknown'), staff: !!req.user, code: null, unknown: true });
  }
  const a = codes.action(code.action);
  const staff = !!a && mayRun(req.user, a);
  const info = a ? await a.describe(code, { lang: staff ? i18n.MAIN : lang, public: !staff }) : null;
  if (!staff) {
    // Ohne Recht: wofür der Code gilt, ohne Personendaten
    return res.render('codes/scan', {
      title: i18n.t(lang, 'code.title'), staff: false, code, info: info && { title: info.title, subtitle: info.subtitle, publicNote: info.publicNote },
      unavailable: !a, revoked: !!code.revoked_at, loggedIn: !!req.user, token,
    });
  }
  // Links nur zu Seiten, die die Person ansehen darf
  if (info && info.links) info.links = info.links.filter((l) => access.canPath(req.user, l.href.split(/[?#]/)[0], 'GET'));
  // Ergebnis eines eben ausgelösten Scans
  let scan = null;
  if (req.query.r) {
    scan = await codes.scanById(String(req.query.r));
    if (scan && scan.code_id !== code.id) scan = null;
  }
  const blocked = codes.state(code);
  const check = blocked ? { status: 'error', message: STATE_TEXT[blocked] } : await (a.check ? a.check(code, info, { user: req.user }) : { status: 'ok' });
  const history = await codes.scans([code.id]);
  res.render('codes/scan', {
    title: a.label, staff: true, code, a, info, check, scan, look: scan ? RESULT_LOOK[scan.result] || 'warn' : null,
    auto: !scan && a.auto && check.status === 'ok', history: history.slice(0, 10), token,
  });
}));

pub.post('/:token', asyncHandler(async (req, res) => {
  const { code, a } = await load(req.params.token);
  if (!a) throw new HttpError(404, 'Diese Aktion ist nicht verfügbar.');
  if (!mayRun(req.user, a)) throw new HttpError(req.user ? 403 : 401, 'Bitte mit einem Konto anmelden, das diese Aktion auslösen darf.');
  const info = await a.describe(code, { lang: i18n.MAIN });
  const blocked = codes.state(code);
  let scanId;
  await withTransaction(async (conn) => {
    if (blocked) {
      scanId = await codes.log(conn, code, { result: blocked, note: STATE_TEXT[blocked], userId: req.user.id });
      return;
    }
    const check = a.check ? await a.check(code, info, { user: req.user, conn }) : { status: 'ok' };
    if (check.status === 'error') {
      scanId = await codes.log(conn, code, { result: 'refused', day: check.day, note: check.message, userId: req.user.id });
      return;
    }
    const r = await a.run(conn, code, info, { user: req.user, check, note: req.body.note });
    scanId = await codes.log(conn, code, { result: r.result, day: r.day, note: r.message, userId: req.user.id });
  });
  res.redirect(303, `/c/${code.token}?r=${scanId}`);
}));

module.exports = { pub, mayRun, RESULT_LOOK };
