const i18n = require('./i18n');
const time = require('./time');
const config = require('../config');
const countries = require('./countries');

/**
 * Hilfen für Ansichten in einer Sprache: t(key, vars), Datums-, Zeit- und Geldformate, Ländernamen.
 * Das i18n-Modul setzt sie je Anfrage (?lang); die Seite einer Buchung setzt die Sprache der Buchung.
 */
function viewLocals(lang) {
  lang = i18n.pick(lang);
  const loc = i18n.locale(lang);
  return {
    lang,
    locale: loc,
    t: (key, vars) => i18n.t(lang, key, vars),
    formatDate: (d, opts = {}) => time.formatDate(d, { ...opts, lang }),
    formatDateRange: (a, b) => time.formatDateRange(a, b, lang),
    formatSessionTime: (s) => time.formatSessionTime(s, lang),
    formatInZone: (d, tz) => time.formatInZone(d, tz, lang),
    formatDateTime: (d) => (d ? new Date(d).toLocaleString(loc, { dateStyle: 'medium', timeStyle: 'short', timeZone: config.timezone }) : '–'),
    formatMoneyBooking: (cents) => i18n.money(cents, config.currency, lang),
    countryName: (code) => countries.nameOf(code, lang),
    withLang: (url) => withLang(url, lang),
  };
}

/** Eigene Adresse mit ?lang (nur wenn nicht Deutsch), z. B. Links auf öffentlichen Seiten */
function withLang(url, lang) {
  if (!url || lang === i18n.MAIN || !String(url).startsWith('/')) return url;
  const [path, hash] = String(url).split('#');
  return `${path}${path.includes('?') ? '&' : '?'}lang=${encodeURIComponent(lang)}${hash != null ? '#' + hash : ''}`;
}

/** Nur t, lang und locale (Verwaltung: Formate bleiben wie in app.locals) */
function textLocals(lang) {
  lang = i18n.pick(lang);
  return { lang, locale: i18n.locale(lang), t: (key, vars) => i18n.t(lang, key, vars), withLang: (url) => url };
}

module.exports = { viewLocals, textLocals, withLang };
