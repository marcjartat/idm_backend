const express = require('express');
const service = require('./widgets.service');
const i18n = require('../../lib/i18n');
const access = require('../../lib/access');
const { asyncHandler, ValidationError } = require('../../lib/errors');

/* ---------- Einbett-Modus ---------- */

const ID_RE = /^[a-z0-9]{1,20}$/;

/** Vorschau aus der Verwaltung: Einstellungen im Parameter wpreview (base64url JSON), nur mit Recht auf Widgets */
function previewSettings(req) {
  if (!req.query.wpreview || !access.can(req.user, 'widgets', 'write')) return null;
  try { return service.normalize(JSON.parse(Buffer.from(String(req.query.wpreview), 'base64url').toString('utf8'))); } catch (err) { return null; }
}

/**
 * Öffentliche Seite mit ?embed=<Erscheinungsbild>: schlichtes Layout ohne Kopfzeile, Farben des Erscheinungsbilds,
 * Einbetten nur auf erlaubten Webseiten, Weiterleitungen bleiben im Widget.
 */
function embedMode(req, res, next) {
  const key = String(req.query.embed || '');
  if (!key || /^\/(admin|api|static)(\/|$)/.test(req.path) || !service.KEY_RE.test(key)) return next();
  const theme = service.themeByKey(key) || service.themeByKey('standard') || service.listThemes()[0];
  if (!theme) return next();
  const settings = previewSettings(req) || theme.settings;
  const id = ID_RE.test(String(req.query.wid || '')) ? String(req.query.wid) : 'w';
  const scope = service.SCOPES.includes(req.query.ws) ? req.query.ws : 'list';
  const params = new URLSearchParams({ embed: key, wid: id, ws: scope });
  // Sprache des Widgets bleibt auf allen Seiten im Rahmen erhalten
  const lang = i18n.pick(req.query.lang);
  if (lang !== i18n.MAIN) params.set('lang', lang);
  if (req.query.wpreview && settings !== theme.settings) params.set('wpreview', String(req.query.wpreview));
  // Seite mit dem Widget (vom Einbau-Skript): dorthin geht es nach der Zahlung zurück
  const ret = service.validReturnUrl(req.query.wret);
  if (ret) params.set('wret', ret);

  res.locals.embed = { key, id, scope, ret, css: service.css(settings), classes: service.classes(settings), params: params.toString() };

  // Einbetten erlauben: nur auf den eingetragenen Webseiten (leer = überall), immer auf der eigenen (Vorschau)
  const origins = service.allowedOrigins();
  res.removeHeader('X-Frame-Options');
  res.set('Content-Security-Policy', `frame-ancestors ${origins.length ? `'self' ${origins.join(' ')}` : '*'}`);

  // Weiterleitungen im Widget halten; fremde Adressen (z. B. Zahlungsanbieter) verlassen den Rahmen
  const redirect = res.redirect.bind(res);
  res.redirect = (a, b) => {
    const status = typeof a === 'number' ? a : 302;
    let url = String(typeof a === 'number' ? b : a);
    // Absolute Adresse der eigenen Seite (z. B. Testzahlung) wie eine relative behandeln
    if (url.startsWith(`${service.ownOrigin()}/`)) url = url.slice(service.ownOrigin().length);
    if (url.startsWith('/') && !url.startsWith('//') && !/^\/(admin|api)(\/|$)/.test(url)) {
      const [path, hash] = url.split('#');
      const u = new URL(path, 'http://x');
      params.forEach((v, k) => u.searchParams.set(k, v));
      return redirect(status, `${u.pathname}${u.search}${hash != null ? `#${hash}` : ''}`);
    }
    if (/^https?:\/\//i.test(url) && !url.startsWith(service.ownOrigin())) {
      // Zur Zahlung: Seite mit dem Widget merken, damit es danach wieder ins Widget geht
      const pay = /^\/buchung\/([A-Za-z0-9_-]{43})\/bezahlen$/.exec(req.path);
      const remember = ret && pay ? service.rememberReturn(pay[1], ret) : Promise.resolve();
      return remember.then(() => res.status(200).render('widgets/leave', { title: i18n.t(lang, 'widget.leave_title'), url })).catch(next);
    }
    return redirect(status, url);
  };
  next();
}

/**
 * Zurück vom Zahlungsanbieter (ganzes Fenster, ohne Widget): Kam die Person aus einem Widget,
 * geht es statt auf unsere Buchungsseite zurück auf die fremde Seite, mit Einmal-Code für das Widget.
 */
function returnFromProvider(req, res, next) {
  const m = req.method === 'GET' && !req.query.embed && /^\/buchung\/([A-Za-z0-9_-]{43})\/zahlung\/[^/]+$/.exec(req.path);
  if (!m) return next();
  const token = m[1];
  const redirect = res.redirect.bind(res);
  res.redirect = (a, b) => {
    const status = typeof a === 'number' ? a : 302;
    const url = String(typeof a === 'number' ? b : a);
    if (!url.startsWith(`/buchung/${token}`)) return redirect(status, url);
    service.takeReturn(token, url)
      .then((host) => redirect(host ? 303 : status, host || url))
      .catch((err) => { console.error('Rückkehr ins Widget:', err.message); redirect(status, url); });
  };
  next();
}

/* ---------- Öffentlich ---------- */

const pub = express.Router();

// Einbau-Skript für fremde Seiten
pub.get('/widget.js', (req, res) => {
  res.type('application/javascript').set('Cache-Control', 'public, max-age=3600').set('Access-Control-Allow-Origin', '*').send(service.hostScript());
});

// Einmal-Code von der fremden Seite einlösen (das Einbau-Skript öffnet das Widget hier) → Buchung im Widget
pub.get('/widget/zurueck/:code', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.redirect(303, (await service.redeemReturn(req.params.code)) || '/veranstaltungen');
}));

/* ---------- Verwaltung ---------- */

const admin = express.Router();

const NOTICES = {
  created: 'Erscheinungsbild angelegt.', saved: 'Erscheinungsbild gespeichert.', deleted: 'Erscheinungsbild gelöscht.', origins: 'Erlaubte Webseiten gespeichert.',
  intro: 'Einleitung der Liste gespeichert.',
};

async function renderIndex(req, res, { errors = {}, origins = null, intro = null, status = 200 } = {}) {
  // Einleitung: nach einem Fehler die Eingaben, sonst die gespeicherten Texte
  const stored = await service.introStored();
  const introForm = intro
    ? { de: intro.list_intro || '', tr: service.introTr.form(null, intro) }
    : { de: stored.de || '', tr: service.introTr.form(stored.tr, null) };
  res.status(status).render('widgets/admin/index', {
    title: 'Widgets', themes: service.listThemes(), errors,
    origins: origins != null ? origins : service.allowedOrigins().join('\n'),
    introForm, introStatus: service.introTr.status({ list_intro: introForm.de }, stored.tr),
    notice: NOTICES[req.query.notice] || null,
  });
}

admin.get('/', asyncHandler((req, res) => renderIndex(req, res)));

admin.post('/einleitung', asyncHandler(async (req, res) => {
  try {
    await service.saveIntro(req.body, req.user);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderIndex(req, res, { errors: err.errors, intro: req.body, status: 422 });
  }
  res.redirect('/admin/widgets?notice=intro');
}));

admin.post('/webseiten', asyncHandler(async (req, res) => {
  try {
    await service.saveOrigins(req.body.allowed_origins, req.user);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderIndex(req, res, { errors: err.errors, origins: String(req.body.allowed_origins || ''), status: 422 });
  }
  res.redirect('/admin/widgets?notice=origins');
}));

/** Beispiele für die Vorschau: eine veröffentlichte Veranstaltung und ein buchbarer Termin */
async function sample() {
  const db = require('../../db/pool');
  const [ev] = await db.query("SELECT slug FROM events WHERE status = 'published' ORDER BY title LIMIT 1");
  const [oc] = await db.query(`SELECT o.id FROM event_occurrences o JOIN events e ON e.id = o.event_id
    LEFT JOIN event_booking eb ON eb.event_id = e.id LEFT JOIN event_occurrence_booking ob ON ob.occurrence_id = o.id
    WHERE o.status = 'published' AND e.status = 'published' AND COALESCE(ob.mode, eb.mode) IN ('direct', 'request')
      AND (o.ends_at IS NULL OR o.ends_at >= UTC_TIMESTAMP()) ORDER BY o.starts_at LIMIT 1`);
  return { event: ev[0] ? ev[0].slug : null, occurrence: oc[0] ? oc[0].id : null };
}

async function renderTheme(req, res, { theme = null, form, errors = {}, status = 200 }) {
  res.status(status).render('widgets/admin/theme', {
    sample: await sample(),
    title: theme ? `Erscheinungsbild ${theme.name}` : 'Erscheinungsbild anlegen', theme, form, errors,
    fonts: service.FONTS, sizes: service.SIZES, radii: service.RADII, densities: service.DENSITY, schemes: service.SCHEMES, lists: service.LISTS,
    notice: NOTICES[req.query.notice] || null,
  });
}

const formOf = (t) => ({ name: t.name, theme_key: t.theme_key, ...t.settings });

admin.get('/themes/new', asyncHandler((req, res) => renderTheme(req, res, { form: { name: '', theme_key: '', ...service.DEFAULTS } })));

admin.post('/themes/new', asyncHandler(async (req, res) => {
  try {
    const id = await service.createTheme(req.body, req.user);
    res.redirect(`/admin/widgets/themes/${id}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderTheme(req, res, { form: { ...service.normalize(req.body), ...req.body }, errors: err.errors, status: 422 });
  }
}));

admin.get('/themes/:id', asyncHandler(async (req, res) => {
  const theme = await service.themeById(req.params.id);
  await renderTheme(req, res, { theme, form: formOf(theme) });
}));

admin.post('/themes/:id', asyncHandler(async (req, res) => {
  const theme = await service.themeById(req.params.id);
  try {
    await service.updateTheme(theme.id, req.body, req.user);
    res.redirect(`/admin/widgets/themes/${theme.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderTheme(req, res, { theme, form: { ...service.normalize(req.body), ...req.body }, errors: err.errors, status: 422 });
  }
}));

admin.post('/themes/:id/delete', asyncHandler(async (req, res) => {
  try {
    await service.removeTheme(req.params.id);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderIndex(req, res, { errors: err.errors, status: 422 });
  }
  res.redirect('/admin/widgets?notice=deleted');
}));

// Einbaucode zusammenstellen
admin.get('/einbau', asyncHandler(async (req, res) => {
  const db = require('../../db/pool');
  const [events] = await db.query("SELECT slug, title FROM events WHERE status = 'published' ORDER BY title");
  const occurrences = (await require('../events/occurrences.repository').list({ when: 'upcoming', publicOnly: true })).filter((o) => o.status === 'published');
  let categories = [];
  if (require('../../lib/modules').isEnabled('categories')) {
    [categories] = await db.query("SELECT DISTINCT slug, label FROM categories WHERE is_active = 1 AND entity_type = 'event' ORDER BY label").catch(() => [[]]);
  }
  res.render('widgets/admin/embed', {
    title: 'Einbaucode', themes: service.listThemes(), events, occurrences, categories, origin: service.ownOrigin(), langs: i18n.active(),
    hasOrigins: service.allowedOrigins().length > 0,
  });
}));

// Einbau-Skript zum Ablegen auf der eigenen Webseite
admin.get('/download', (req, res) => {
  res.type('application/javascript').attachment('veranstaltungen-widget.js').send(service.hostScript());
});

module.exports = { embedMode, returnFromProvider, pub, admin };
