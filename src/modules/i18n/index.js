const path = require('path');
const express = require('express');
const i18n = require('../../lib/i18n');
const views = require('../../lib/i18n-views');
const modules = require('../../lib/modules');
const db = require('../../db/pool');
const { asyncHandler, ValidationError, HttpError } = require('../../lib/errors');

// Kernmodul: Mehrsprachigkeit.
// - Sprache je Anfrage: ?lang=<code> (nur aktive Sprachen), sonst Deutsch. Steht in req.lang und res.locals.lang.
// - Sprachen (nur Admins): welche Sprachen die Instanz anbietet. Deutsch ist die Hauptsprache.
// - Übersetzungen (Bereich „Übersetzungen“): Oberflächentexte je Sprache; Vorgaben aus src/i18n/*.json.
// Redaktionelle Inhalte übersetzen die Module selbst (lib/translations.js, Reiter in ihren Formularen).

/* ---------- Sprachen ---------- */

const languages = express.Router();
languages.use((req, res, next) => next(req.user && req.user.is_admin ? undefined : new HttpError(403, 'Sprachen dürfen nur Admins einstellen.')));

const LANG_NOTICES = { added: 'Sprache hinzugefügt.', saved: 'Sprachen gespeichert.' };

function renderLanguages(req, res, { error = null, status = 200 } = {}) {
  const list = i18n.all();
  const have = new Set(list.map((l) => l.code));
  res.status(status).render('i18n/languages', {
    title: 'Sprachen', list, error, notice: LANG_NOTICES[req.query.notice] || null,
    suggestions: i18n.SUGGESTED.filter((c) => !have.has(c)).map((c) => ({ value: c, label: `${i18n.label(c)} (${c})` })),
  });
}

languages.get('/', (req, res) => renderLanguages(req, res));

languages.post('/', asyncHandler(async (req, res) => {
  const code = String(req.body.code || '').trim().toLowerCase();
  if (!i18n.CODE_RE.test(code)) return renderLanguages(req, res, { error: 'Bitte einen Sprachcode nach ISO 639-1 wählen, z. B. fr.', status: 422 });
  if (i18n.all().some((l) => l.code === code)) return renderLanguages(req, res, { error: 'Diese Sprache gibt es schon.', status: 422 });
  const [[m]] = await db.query('SELECT COALESCE(MAX(sort_order), 0) + 10 AS n FROM languages');
  await db.query('INSERT INTO languages (code, sort_order) VALUES (?, ?)', [code, m.n]);
  await i18n.load();
  res.redirect('/admin/languages?notice=added');
}));

// Alle Zeilen auf einmal: active_<code> (1), sort_<code>
languages.post('/save', asyncHandler(async (req, res) => {
  for (const l of i18n.all()) {
    const sort = Number.parseInt(req.body[`sort_${l.code}`], 10);
    await db.query('UPDATE languages SET is_active = ?, sort_order = ? WHERE code = ?',
      [l.main || req.body[`active_${l.code}`] === '1' ? 1 : 0, l.main ? 0 : Number.isFinite(sort) ? Math.max(1, Math.min(sort, 100000)) : l.sort_order, l.code]);
  }
  await i18n.load();
  res.redirect('/admin/languages?notice=saved');
}));

/* ---------- Übersetzungen der Oberflächentexte ---------- */

const translations = express.Router();

/** Gruppe eines Schlüssels für die Anzeige: booking.status.confirmed → booking.status */
const groupOf = (key) => key.split('.').slice(0, -1).join('.') || key;

function renderTranslations(req, res, { error = null, status = 200 } = {}) {
  const langs = i18n.active();
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 100);
  const missing = req.query.missing === '1';
  let rows = i18n.entries(langs);
  if (q) rows = rows.filter((r) => r.key.toLowerCase().includes(q) || langs.some((l) => String(r.values[l].value || '').toLowerCase().includes(q)));
  if (missing) rows = rows.filter((r) => langs.some((l) => r.values[l].value == null));
  const missingCount = i18n.entries(langs).filter((r) => langs.some((l) => r.values[l].value == null)).length;
  res.status(status).render('i18n/translations', {
    title: 'Übersetzungen', rows, langs: langs.map((c) => ({ code: c, label: i18n.label(c) })), q, missing, missingCount, groupOf, error,
    notice: req.query.notice === 'saved' ? 'Übersetzungen gespeichert.' : null,
  });
}

translations.get('/', (req, res) => renderTranslations(req, res));

// Felder v__<sprache>__<schlüssel>; nur geänderte Werte werden gespeichert, leer = Vorgabe aus der Datei
translations.post('/', asyncHandler(async (req, res) => {
  const langs = i18n.active();
  let n = 0;
  for (const [name, raw] of Object.entries(req.body)) {
    const m = /^v__([a-z]{2,3})__(.+)$/.exec(name);
    if (!m || !langs.includes(m[1]) || !i18n.isKey(m[2])) continue;
    const value = String(raw).replace(/\r\n/g, '\n').trim();
    if (value.length > 5000) throw new ValidationError({ translations: 'Ein Text ist zu lang (höchstens 5000 Zeichen).' });
    const row = i18n.entries([m[1]]).find((r) => r.key === m[2]).values[m[1]];
    const current = row.override != null ? row.override : row.file || '';
    if (value === current) continue;
    await i18n.saveOverride(m[1], m[2], value || null, req.user.id);
    n++;
  }
  const back = new URLSearchParams({ ...(req.body.q ? { q: req.body.q } : {}), ...(req.body.missing === '1' ? { missing: '1' } : {}), notice: 'saved' });
  res.redirect(`/admin/translations?${back}`);
}));

module.exports = {
  name: 'i18n',
  label: 'Sprachen',
  description: 'Sprachen der Instanz, Sprache je Anfrage (?lang=), Übersetzungen der Oberflächentexte.',
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    require('../../lib/access').registerArea({ key: 'translations', label: 'Übersetzungen', prefixes: ['/admin/translations'], hint: 'Bearbeiten: Oberflächentexte übersetzen' });
    modules.onLoad(i18n.load);
    // Sprache der Anfrage (öffentliche Seiten und API); die Verwaltung bleibt deutsch
    app.use((req, res, next) => {
      req.lang = i18n.pick(req.query.lang);
      // Öffentliche Seiten in der Sprache der Anfrage; die Verwaltung bekommt nur t (deutsch)
      Object.assign(res.locals, req.path.startsWith('/admin') ? views.textLocals(i18n.MAIN) : views.viewLocals(req.lang));
      next();
    });
    Object.assign(app.locals, { i18nOthers: i18n.others, langLabel: i18n.label, countryName: require('../../lib/countries').nameOf });
    app.use('/admin/languages', languages);
    app.use('/admin/translations', translations);
    app.locals.nav.push(
      { href: '/admin/translations', label: 'Übersetzungen', order: 68, group: 'settings' },
      { href: '/admin/languages', label: 'Sprachen', order: 69, group: 'settings' },
    );
  },
};
