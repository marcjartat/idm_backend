const crypto = require('crypto');
const db = require('../../db/pool');
const config = require('../../config');
const color = require('../../lib/color');
const { ValidationError, HttpError } = require('../../lib/errors');
const { text } = require('../../lib/input');
const i18n = require('../../lib/i18n');
const { richText } = require('../../lib/richtext');

// Einleitung der Liste: Deutsch in widget_settings (Zeile 1), andere Sprachen in widget_settings_translations
const introTr = require('../../lib/translations').create({
  table: 'widget_settings_translations', idColumn: 'settings_id', fields: { list_intro: { richtext: true } },
});

/* ---------- Erscheinungsbilder ---------- */

// Stellschrauben eines Erscheinungsbilds. Fehlende Werte nehmen diese Vorgaben.
const DEFAULTS = {
  accent: '#1f6feb', text: '#1f2328', background: '#ffffff', transparent: false,
  font: 'system', font_custom: '', size: 16, radius: 6, density: 'normal', scheme: 'light', list: 'cards', images: true, heading: false, intro: true,
};
const FONTS = {
  system: { label: 'Systemschrift', css: "system-ui,-apple-system,'Segoe UI',Roboto,sans-serif" },
  arial: { label: 'Arial / Helvetica', css: 'Arial,Helvetica,sans-serif' },
  verdana: { label: 'Verdana', css: 'Verdana,Geneva,sans-serif' },
  georgia: { label: 'Georgia (mit Serifen)', css: "Georgia,'Times New Roman',serif" },
  custom: { label: 'Eigene Angabe', css: null },
};
const SIZES = [14, 15, 16, 17, 18];
const RADII = { 0: 'eckig', 3: 'leicht', 6: 'normal', 10: 'rund', 16: 'sehr rund' };
const DENSITY = { compact: 'kompakt', normal: 'normal', airy: 'luftig' };
const SCHEMES = { light: 'hell', dark: 'dunkel', auto: 'automatisch (nach Einstellung des Geräts)' };
const LISTS = { cards: 'Karten mit Bild', list: 'Liste mit Bild links', compact: 'kompakt (Titel und Termin)' };
const DARK = { text: '#e6edf3', background: '#0d1117' };
const KEY_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** Gespeicherte oder übergebene Werte → vollständige, gültige Einstellungen */
function normalize(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const pick = (v, ok, d) => (ok(v) ? v : d);
  const font = FONTS[r.font] ? r.font : DEFAULTS.font;
  // Eigene Schrift nur als Liste von Namen (keine Klammern, Semikolons o. Ä.), damit das CSS sauber bleibt
  const custom = String(r.font_custom || '').replace(/[^A-Za-z0-9 ,'"-]/g, '').slice(0, 200).trim();
  return {
    accent: color.normalize(r.accent) || DEFAULTS.accent,
    text: color.normalize(r.text) || DEFAULTS.text,
    background: color.normalize(r.background) || DEFAULTS.background,
    transparent: r.transparent === true || r.transparent === '1',
    font: font === 'custom' && !custom ? DEFAULTS.font : font,
    font_custom: custom,
    size: pick(Number(r.size), (v) => SIZES.includes(v), DEFAULTS.size),
    radius: pick(Number(r.radius), (v) => RADII[v] !== undefined, DEFAULTS.radius),
    density: DENSITY[r.density] ? r.density : DEFAULTS.density,
    scheme: SCHEMES[r.scheme] ? r.scheme : DEFAULTS.scheme,
    list: LISTS[r.list] ? r.list : DEFAULTS.list,
    images: !(r.images === false || r.images === '0'),
    heading: r.heading === true || r.heading === '1',
    intro: !(r.intro === false || r.intro === '0'),
  };
}

/** Farbvariablen für eine Kombination aus Text und Hintergrund */
function palette(textColor, bg, accent) {
  const mix = (p) => `color-mix(in srgb,${textColor} ${p}%,${bg})`;
  return `--ink:${textColor};--paper:${bg};--muted:${mix(62)};--line:${mix(20)};--soft:${mix(5)};--accent:${accent};--accent-fg:${color.autoText(accent)}`;
}

/** CSS für den Einbett-Modus. Alle Werte sind geprüft (normalize), daher ohne weiteres Escaping. */
function css(s) {
  const font = s.font === 'custom' ? `${s.font_custom},${FONTS.system.css}` : FONTS[s.font].css;
  const page = (bg) => (s.transparent ? 'transparent' : bg);
  const light = palette(s.text, s.background, s.accent);
  const dark = palette(DARK.text, DARK.background, s.accent);
  const parts = [
    `:root{${s.scheme === 'dark' ? dark : light};--r:${s.radius}px;--r2:${Math.round(s.radius * 1.35)}px;color-scheme:${s.scheme === 'auto' ? 'light dark' : s.scheme}}`,
    `html{font-size:${s.size}px}`,
    '.btn:not(.ghost){color:var(--accent-fg)}',
    `body{font-family:${font};font-size:1rem;background:${page(s.scheme === 'dark' ? DARK.background : s.background)}}`,
  ];
  if (s.scheme === 'auto') parts.push(`@media (prefers-color-scheme:dark){:root{${dark}}body{background:${page(DARK.background)}}}`);
  if (s.density === 'compact') parts.push('body{line-height:1.4}.public,.panel{padding:1rem}.cards{gap:.6rem}.cbody{padding:.6rem .8rem}');
  if (s.density === 'airy') parts.push('body{line-height:1.65}.public,.panel{padding:2rem}.cards{gap:1.5rem}.cbody{padding:1rem 1.2rem}');
  return parts.join('\n');
}

/** Klassen am body: Darstellung der Liste, Bilder, Überschrift, Einleitung */
const classes = (s) => ['embed', `w-list-${s.list}`, s.images ? '' : 'w-noimg', s.heading ? '' : 'w-nohead', s.intro ? '' : 'w-nointro'].filter(Boolean).join(' ');

let themeCache = new Map(); // theme_key → { id, theme_key, name, settings }
let originCache = [];

const parseTheme = (r) => ({ ...r, settings: normalize(typeof r.settings === 'string' ? JSON.parse(r.settings) : r.settings) });

async function loadCache() {
  const [rows] = await db.query('SELECT id, theme_key, name, settings, updated_at FROM widget_themes ORDER BY name');
  themeCache = new Map(rows.map((r) => [r.theme_key, parseTheme(r)]));
  const [s] = await db.query('SELECT allowed_origins FROM widget_settings WHERE id = 1');
  originCache = parseOrigins((s[0] && s[0].allowed_origins) || '').origins;
}

const listThemes = () => [...themeCache.values()];
const themeByKey = (key) => themeCache.get(key) || null;
const allowedOrigins = () => originCache;

async function themeById(id) {
  const t = listThemes().find((x) => x.id === id);
  if (!t) throw new HttpError(404, 'Erscheinungsbild nicht gefunden');
  return t;
}

/** Formular → { name, theme_key, settings } oder ValidationError */
function readTheme(body, { id = null } = {}) {
  const errors = {};
  const name = text(body.name);
  const key = String(body.theme_key || '').trim().toLowerCase();
  if (!name) errors.name = 'Bitte einen Namen angeben.';
  else if (name.length > 100) errors.name = 'Höchstens 100 Zeichen.';
  if (!KEY_RE.test(key)) errors.theme_key = 'Nur Kleinbuchstaben, Ziffern und Bindestrich, höchstens 40 Zeichen.';
  else if (listThemes().some((t) => t.theme_key === key && t.id !== id)) errors.theme_key = 'Diesen Schlüssel gibt es schon.';
  for (const f of ['accent', 'text', 'background']) if (!color.normalize(body[f])) errors[f] = 'Bitte eine Farbe wählen.';
  if (body.font === 'custom' && !String(body.font_custom || '').trim()) errors.font_custom = 'Bitte den Namen der Schrift angeben.';
  const settings = normalize({ ...body, transparent: body.transparent === '1', images: body.images === '1', heading: body.heading === '1', intro: body.intro === '1' });
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return { name, theme_key: key, settings };
}

async function createTheme(body, user) {
  const v = readTheme(body);
  const id = crypto.randomUUID();
  await db.query('INSERT INTO widget_themes (id, theme_key, name, settings, created_by_user_id, updated_by_user_id) VALUES (?, ?, ?, ?, ?, ?)',
    [id, v.theme_key, v.name, JSON.stringify(v.settings), user.id, user.id]);
  await loadCache();
  return id;
}

async function updateTheme(id, body, user) {
  await themeById(id);
  const v = readTheme(body, { id });
  await db.query('UPDATE widget_themes SET theme_key = ?, name = ?, settings = ?, updated_by_user_id = ? WHERE id = ?',
    [v.theme_key, v.name, JSON.stringify(v.settings), user.id, id]);
  await loadCache();
}

async function removeTheme(id) {
  await themeById(id);
  if (listThemes().length <= 1) throw new ValidationError({ theme: 'Das letzte Erscheinungsbild lässt sich nicht löschen.' });
  await db.query('DELETE FROM widget_themes WHERE id = ?', [id]);
  await loadCache();
}

/* ---------- Erlaubte Webseiten ---------- */

/** Eine Adresse je Zeile → { origins: ['https://www.firma.at'], errors: [Zeilen] } */
function parseOrigins(raw) {
  const origins = [];
  const bad = [];
  for (const line of String(raw || '').split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean)) {
    try {
      const u = new URL(/^https?:\/\//i.test(line) ? line : `https://${line}`);
      if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error('x');
      if (!origins.includes(u.origin)) origins.push(u.origin);
    } catch (err) {
      bad.push(line);
    }
  }
  return { origins, bad };
}

async function saveOrigins(raw, user) {
  const { origins, bad } = parseOrigins(raw);
  if (bad.length) throw new ValidationError({ allowed_origins: `Keine gültige Adresse: ${bad.slice(0, 3).join(', ')}` });
  if (origins.length > 50) throw new ValidationError({ allowed_origins: 'Höchstens 50 Adressen.' });
  await db.query('UPDATE widget_settings SET allowed_origins = ?, updated_by_user_id = ? WHERE id = 1', [origins.join('\n') || null, user.id]);
  await loadCache();
}

/* ---------- Einleitung der Liste ---------- */

/** Gespeicherte Einleitung: { de: HTML|null, tr: { [lang]: { list_intro } } } */
async function introStored() {
  const [[r]] = await db.query('SELECT list_intro FROM widget_settings WHERE id = 1');
  return { de: (r && r.list_intro) || null, tr: await introTr.of(1) };
}

/** Einleitung in einer Sprache (sonst Deutsch); null, wenn keine gepflegt ist */
async function listIntro(lang = i18n.MAIN) {
  const [[r]] = await db.query('SELECT list_intro FROM widget_settings WHERE id = 1');
  const de = (r && r.list_intro) || null;
  const t = (await introTr.forLang([1], i18n.pick(lang)))[1];
  return (t && t.list_intro) || de;
}

/** Formular der Verwaltung → speichern (leer = keine Einleitung) */
async function saveIntro(body, user) {
  const de = richText(body.list_intro || '') || null;
  const errors = {};
  if (de && Buffer.byteLength(de) > 65535) errors.list_intro = 'Der Text ist zu lang.';
  const t = introTr.read(body);
  Object.assign(errors, t.errors);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  await db.query('UPDATE widget_settings SET list_intro = ?, updated_by_user_id = ? WHERE id = 1', [de, user.id]);
  await introTr.save(db, 1, t.values, user.id);
}

/* ---------- Einbau ---------- */

const ownOrigin = () => new URL(config.publicUrl).origin;
const SCOPES = ['list', 'event', 'booking'];

/** Einbau-Skript für die fremde Seite; unsere Adresse steht fest drin (auch in der heruntergeladenen Datei) */
function hostScript() {
  const src = require('fs').readFileSync(require('path').join(__dirname, 'widget-host.js'), 'utf8');
  return src.replace('__ORIGIN__', ownOrigin());
}

/* ---------- Rückkehr ins Widget nach der Zahlung ---------- */

const RETURN_WINDOW_H = 3; // so lange nach dem Verlassen zur Zahlung gilt die Rückkehr
const CODE_MINUTES = 30; // so lange gilt der Einmal-Code auf der fremden Seite
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');

/**
 * Seite, auf der das Widget eingebaut ist (vom Einbau-Skript), oder null.
 * Nur http(s) und, wenn Webseiten eingetragen sind, nur auf diesen; sonst nur https (lokal auch http).
 * Ohne Fragment und ohne alten Code, damit die Rückkehr sauber landet.
 */
function validReturnUrl(raw) {
  const s = String(raw || '');
  if (!s || s.length > 1000) return null;
  let u;
  try { u = new URL(s); } catch (err) { return null; }
  if (u.username || u.password) return null;
  const origins = allowedOrigins();
  if (origins.length) { if (!origins.includes(u.origin)) return null; } else if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ownOrigin().startsWith('http:'))) return null;
  u.hash = '';
  u.searchParams.delete('vbw');
  return u.toString();
}

/** Beim Verlassen des Widgets zur Zahlung: Rückkehr-Seite für diese Buchung merken (ersetzt ältere) */
async function rememberReturn(bookingToken, returnUrl) {
  const [rows] = await db.query('SELECT id FROM bookings WHERE access_token = ?', [bookingToken]);
  if (!rows[0]) return;
  await db.query('DELETE FROM widget_returns WHERE booking_id = ? AND code_hash IS NULL', [rows[0].id]);
  await db.query('INSERT INTO widget_returns (id, booking_id, return_url) VALUES (?, ?, ?)', [crypto.randomUUID(), rows[0].id, returnUrl]);
}

/**
 * Zurück vom Anbieter: gibt es eine offene Rückkehr für diese Buchung, Einmal-Code anlegen
 * und die Adresse der fremden Seite mit ?vbw=<Code> liefern; sonst null (dann bleibt alles wie ohne Widget).
 */
async function takeReturn(bookingToken, targetPath) {
  const [rows] = await db.query(`SELECT r.id, r.return_url FROM widget_returns r JOIN bookings b ON b.id = r.booking_id
    WHERE b.access_token = ? AND r.code_hash IS NULL AND r.created_at > NOW(3) - INTERVAL ? HOUR
    ORDER BY r.created_at DESC LIMIT 1`, [bookingToken, RETURN_WINDOW_H]);
  if (!rows[0] || !validReturnUrl(rows[0].return_url)) return null;
  const code = [...crypto.randomBytes(10)].map((n) => CODE_ALPHABET[n % CODE_ALPHABET.length]).join('');
  await db.query('UPDATE widget_returns SET code_hash = ?, target_path = ?, code_expires_at = ? WHERE id = ?',
    [sha(code), String(targetPath).slice(0, 500), new Date(Date.now() + CODE_MINUTES * 60000), rows[0].id]);
  const u = new URL(rows[0].return_url);
  u.searchParams.set('vbw', code);
  return u.toString();
}

/** Code auf der fremden Seite einlösen → Seite im Widget oder null (unbekannt, abgelaufen, schon benutzt) */
async function redeemReturn(code) {
  if (!/^[A-Z0-9]{6,20}$/.test(String(code || ''))) return null;
  const [r] = await db.query('UPDATE widget_returns SET used_at = NOW(3) WHERE code_hash = ? AND used_at IS NULL AND code_expires_at > ?',
    [sha(code), new Date()]);
  if (!r.affectedRows) return null;
  const [rows] = await db.query('SELECT target_path FROM widget_returns WHERE code_hash = ?', [sha(code)]);
  const path = rows[0] && rows[0].target_path;
  return path && path.startsWith('/buchung/') ? path : null;
}

async function purgeReturns() {
  await db.query('DELETE FROM widget_returns WHERE created_at < NOW(3) - INTERVAL 1 DAY');
}

module.exports = {
  validReturnUrl, rememberReturn, takeReturn, redeemReturn, purgeReturns,
  DEFAULTS, FONTS, SIZES, RADII, DENSITY, SCHEMES, LISTS, KEY_RE, SCOPES,
  normalize, css, classes, loadCache, listThemes, themeByKey, themeById, allowedOrigins,
  createTheme, updateTheme, removeTheme, saveOrigins, ownOrigin, hostScript,
  introTr, introStored, listIntro, saveIntro,
};
