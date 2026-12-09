// Mehrsprachigkeit: Sprachen der Instanz und Oberflächentexte.
//
// - Deutsch (de) ist die Hauptsprache: immer aktiv, immer vollständig, Ersatz für fehlende Übersetzungen.
// - Sprachen stehen in der Tabelle languages (Verwaltung → Sprachen).
// - Oberflächentexte (Statustexte, Labels, Meldungen für Kund:innen): Vorgaben in src/i18n/<sprache>.json
//   (kommen mit jedem Update), Abweichungen aus der Verwaltung in ui_translations. Abweichung gewinnt.
// - t(lang, key, vars): Text in der Sprache, sonst Deutsch, sonst der Schlüssel. {name} wird durch vars.name ersetzt.
// - Die Verwaltung selbst bleibt deutsch; übersetzt wird, was Kund:innen sehen (API, Buchungsseite, Mails, PDF).
const fs = require('fs');
const path = require('path');
const db = require('../db/pool');

const MAIN = 'de';
const DIR = path.join(__dirname, '..', 'i18n');
const CODE_RE = /^[a-z]{2,3}$/;

let languages = [{ code: MAIN, sort_order: 0, is_active: true }];
let files = {};
let overrides = {};

/** Name einer Sprache auf Deutsch (für die Verwaltung) bzw. in der Sprache selbst */
function label(code) {
  try { return new Intl.DisplayNames(['de'], { type: 'language' }).of(code) || code; } catch (err) { return code; }
}
function nativeLabel(code) {
  try { return new Intl.DisplayNames([code], { type: 'language' }).of(code) || code; } catch (err) { return code; }
}

function loadFiles() {
  const out = {};
  for (const f of fs.readdirSync(DIR)) {
    const m = /^([a-z]{2,3})\.json$/.exec(f);
    if (!m) continue;
    try {
      out[m[1]] = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
    } catch (err) {
      console.error(`Sprachdatei ${f} ist kein gültiges JSON:`, err.message);
    }
  }
  files = out;
}

/** Sprachen und Abweichungen aus der Datenbank laden (beim Start und nach Änderungen) */
async function load() {
  loadFiles();
  const [rows] = await db.query('SELECT code, sort_order, is_active FROM languages ORDER BY sort_order, code');
  const list = rows.map((r) => ({ code: r.code, sort_order: r.sort_order, is_active: !!r.is_active || r.code === MAIN }));
  if (!list.some((l) => l.code === MAIN)) list.unshift({ code: MAIN, sort_order: 0, is_active: true });
  languages = list;
  const [ov] = await db.query('SELECT lang, msg_key, value FROM ui_translations');
  const o = {};
  for (const r of ov) (o[r.lang] = o[r.lang] || {})[r.msg_key] = r.value;
  overrides = o;
}

/** Alle Sprachen der Instanz (auch ausgeblendete) mit Namen */
const all = () => languages.map((l) => ({ ...l, label: label(l.code), native: nativeLabel(l.code), main: l.code === MAIN }));
/** Codes der aktiven Sprachen, Deutsch zuerst */
const active = () => languages.filter((l) => l.is_active).map((l) => l.code);
/** Aktive Sprachen außer Deutsch (für Übersetzungsfelder) */
const others = () => active().filter((c) => c !== MAIN);
const isActive = (code) => active().includes(code);

/** Sprache aus einer Angabe (z. B. ?lang=en); unbekannt oder nicht aktiv = Deutsch */
function pick(raw) {
  const c = String(raw || '').trim().toLowerCase();
  return isActive(c) ? c : MAIN;
}

/** Vorgabe aus der Datei bzw. Abweichung eines Textes */
const fileValue = (lang, key) => (files[lang] && files[lang][key] != null ? files[lang][key] : null);
const overrideValue = (lang, key) => (overrides[lang] && overrides[lang][key] != null ? overrides[lang][key] : null);
const valueIn = (lang, key) => (overrideValue(lang, key) != null ? overrideValue(lang, key) : fileValue(lang, key));

function t(lang, key, vars = null) {
  let s = valueIn(lang, key);
  if (s == null && lang !== MAIN) s = valueIn(MAIN, key);
  if (s == null) s = key;
  return vars ? s.replace(/\{([a-z_]+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m)) : s;
}

/** Alle Schlüssel (Deutsch ist die Quelle) mit Werten je Sprache, für die Verwaltung */
function entries(langs) {
  const keys = Object.keys(files[MAIN] || {}).sort();
  return keys.map((key) => ({
    key,
    values: Object.fromEntries(langs.map((l) => [l, { file: fileValue(l, key), override: overrideValue(l, key), value: valueIn(l, key) }])),
  }));
}

const isKey = (key) => Object.prototype.hasOwnProperty.call(files[MAIN] || {}, key);

/** Abweichung speichern; null oder gleich der Vorgabe = Abweichung löschen */
async function saveOverride(lang, key, value, userId) {
  const v = value == null ? null : String(value);
  if (v == null || v === '' || v === fileValue(lang, key)) {
    await db.query('DELETE FROM ui_translations WHERE lang = ? AND msg_key = ?', [lang, key]);
    if (overrides[lang]) delete overrides[lang][key];
    return;
  }
  await db.query(
    `INSERT INTO ui_translations (lang, msg_key, value, updated_by_user_id) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE value = VALUES(value), updated_by_user_id = VALUES(updated_by_user_id)`, [lang, key, v, userId || null]);
  (overrides[lang] = overrides[lang] || {})[key] = v;
}

/** Locale für Datums- und Zahlenformate (Deutsch wie in Österreich) */
const LOCALES = { de: 'de-AT', en: 'en-GB', it: 'it-IT', es: 'es-ES', fr: 'fr-FR', nl: 'nl-NL', pt: 'pt-PT' };
const locale = (lang) => LOCALES[lang] || lang || LOCALES[MAIN];

/** Betrag in Cent als Text in einer Sprache, z. B. „€ 210,00“ bzw. „€210.00“ */
const moneyFormats = {};
function money(cents, currency, lang = MAIN) {
  const k = locale(lang) + currency;
  if (!moneyFormats[k]) {
    try { moneyFormats[k] = new Intl.NumberFormat(locale(lang), { style: 'currency', currency }); } catch (err) { moneyFormats[k] = new Intl.NumberFormat(LOCALES[MAIN], { style: 'currency', currency }); }
  }
  return moneyFormats[k].format((cents || 0) / 100);
}

/** Vorschläge für neue Sprachen in der Verwaltung */
const SUGGESTED = ['en', 'it', 'es', 'fr', 'nl', 'pl', 'cs', 'sk', 'sl', 'hr', 'hu', 'ro', 'pt', 'da', 'sv', 'fi', 'no', 'tr'];

module.exports = { locale, money, MAIN, CODE_RE, SUGGESTED, load, all, active, others, isActive, pick, t, entries, isKey, saveOverride, label, nativeLabel, hasFile: (l) => !!files[l] };
