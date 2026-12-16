// Texte und Links der Instanz. Das Backend speichert nur Inhalte unter Schlüsseln; wo sie erscheinen,
// entscheidet das Frontend. Einige Schlüssel gibt das Backend vor (is_system), weil es sie selbst verwendet:
//   Texte  list_intro, booking_intro ({deadline}), request_intro
//   Links  imprint, privacy, terms, cookies   (privacy/terms: Häkchen beim Buchen, Rückfall auf .env)
// Spalte module: vorgegebene Bausteine, die ein Modul brauchen, sind ausgeblendet, solange es aus ist.
// Weitere Schlüssel legt die Redaktion frei an. Ausgabe in GET /api/config (über lib/public-config).
const crypto = require('crypto');
const db = require('../../db/pool');
const i18n = require('../../lib/i18n');
const modules = require('../../lib/modules');
const { text, int, toKey, lengthErrors, KEY_RE } = require('../../lib/input');
const { richText } = require('../../lib/richtext');
const { isAddress } = require('../../lib/mailer');
const { HttpError, ValidationError } = require('../../lib/errors');

const translations = require('../../lib/translations');
// Texte: zwei Leser auf derselben Tabelle, je nach Format des Bausteins
const trText = {
  html: translations.create({ table: 'site_text_translations', idColumn: 'text_id', fields: { body: { richtext: true } } }),
  plain: translations.create({ table: 'site_text_translations', idColumn: 'text_id', fields: { body: { max: 5000 } } }),
};
const trLink = translations.create({ table: 'site_link_translations', idColumn: 'link_id', fields: { label: { max: 100 }, url: { max: 500 } } });
const trSettings = translations.create({ table: 'site_settings_translations', idColumn: 'settings_id', fields: { site_name: { max: 150 }, contact_name: { max: 150 } } });

const FORMATS = { html: 'formatiert', plain: 'reiner Text' };
const URL_RE = /^(https?:\/\/[^\s]+|mailto:[^\s]+|\/[^\s]*)$/i;
const PLACEHOLDER_RE = /\{([a-z_]+)\}/g;

const isEnabled = () => modules.isEnabled('site-content');
/** Bausteine, deren Modul aus ist, sind ausgeblendet (Verwaltung und API) */
const visible = (r) => !r.module || modules.isEnabled(r.module);
const trOf = (t) => trText[t.text_format === 'plain' ? 'plain' : 'html'];

/* ---------- Texte ---------- */

async function listTexts() {
  const [rows] = await db.query('SELECT * FROM site_texts ORDER BY sort_order, label');
  return rows.filter(visible);
}

async function findText(id) {
  const [rows] = await db.query('SELECT * FROM site_texts WHERE id = ?', [id]);
  if (!rows[0] || !visible(rows[0])) throw new HttpError(404, 'Text nicht gefunden');
  return rows[0];
}

/** Stand der Übersetzungen je Baustein für die Liste */
async function textLangs(rows) {
  const all = await trText.html.allFor(rows.map((r) => r.id));
  return Object.fromEntries(rows.map((r) => [r.id, trOf(r).status({ body: r.body }, all[r.id])]));
}

function readText(body, existing) {
  const errors = {};
  const system = existing && existing.is_system;
  const format = system ? existing.text_format : body.text_format === 'plain' ? 'plain' : 'html';
  const v = {
    label: text(body.label),
    note: system ? existing.note : text(body.note),
    text_format: format,
    text_key: system ? existing.text_key : (text(body.text_key) || toKey(body.label || '')).toLowerCase(),
    body: format === 'plain' ? text(body.body) : richText(body.body || '') || null,
  };
  if (!v.label) errors.label = 'Bitte eine Bezeichnung angeben.';
  if (!system && (!v.text_key || !KEY_RE.test(v.text_key) || v.text_key.length > 50)) {
    errors.text_key = 'Kleinbuchstaben, Ziffern und Unterstriche, mit einem Buchstaben am Anfang, höchstens 50 Zeichen.';
  }
  Object.assign(errors, lengthErrors(v, { label: 100, note: 255 }));
  if (v.body && (format === 'plain' ? v.body.length > 5000 : Buffer.byteLength(v.body) > 65535)) errors.body = 'Der Text ist zu lang.';
  const sort = int(body.sort_order, { min: 0, max: 100000 });
  if (sort.error) errors.sort_order = sort.error;
  v.sort_order = sort.value;
  const t = trText[format].read(body);
  Object.assign(errors, t.errors);
  return { values: v, errors, trValues: t.values };
}

async function textKeyTaken(key, exceptId) {
  const [rows] = await db.query('SELECT id FROM site_texts WHERE text_key = ? AND id <> ?', [key, exceptId || '']);
  return rows.length > 0;
}

const TEXT_FIELDS = ['text_key', 'label', 'note', 'text_format', 'body', 'sort_order'];

async function createText(body, user) {
  const { values, errors, trValues } = readText(body, null);
  if (!errors.text_key && (await textKeyTaken(values.text_key))) errors.text_key = 'Diesen Schlüssel gibt es schon.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) {
    const [[r]] = await db.query('SELECT COALESCE(MAX(sort_order), 0) + 10 AS n FROM site_texts');
    values.sort_order = Number(r.n);
  }
  const id = crypto.randomUUID();
  await db.query(`INSERT INTO site_texts (id, ${TEXT_FIELDS.join(', ')}, updated_by_user_id) VALUES (?, ${TEXT_FIELDS.map(() => '?').join(', ')}, ?)`,
    [id, ...TEXT_FIELDS.map((f) => values[f]), user.id]);
  await trText[values.text_format].save(db, id, trValues, user.id);
  return id;
}

async function updateText(id, body, user) {
  const existing = await findText(id);
  const { values, errors, trValues } = readText(body, existing);
  if (!errors.text_key && (await textKeyTaken(values.text_key, id))) errors.text_key = 'Diesen Schlüssel gibt es schon.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) values.sort_order = existing.sort_order;
  await db.query(`UPDATE site_texts SET ${TEXT_FIELDS.map((f) => `${f} = ?`).join(', ')}, updated_by_user_id = ? WHERE id = ?`,
    [...TEXT_FIELDS.map((f) => values[f]), user.id, id]);
  await trText[values.text_format].save(db, id, trValues, user.id);
}

async function removeText(id) {
  const t = await findText(id);
  if (t.is_system) throw new ValidationError({ delete: 'Dieser Text ist vom Backend vorgegeben und lässt sich nicht löschen. Leer lassen = er erscheint nicht.' });
  await db.query('DELETE FROM site_texts WHERE id = ?', [id]);
}

const textToForm = (t) => ({ label: t.label, note: t.note || '', text_key: t.text_key, text_format: t.text_format, body: t.body || '', sort_order: String(t.sort_order) });

/** Alle Texte in einer Sprache: { schlüssel: Text|null } (Deutsch, wo die Übersetzung fehlt) */
async function texts(lang = i18n.MAIN) {
  const rows = await listTexts();
  const t = await trText.html.forLang(rows.map((r) => r.id), i18n.pick(lang));
  return Object.fromEntries(rows.map((r) => [r.text_key, (t[r.id] && t[r.id].body) || r.body || null]));
}

/**
 * Platzhalter einsetzen. HTML: Absätze und Listenpunkte mit einem Platzhalter ohne Wert entfallen;
 * reiner Text: Zeilen. values: { deadline: '…' } (Werte werden für HTML maskiert)
 */
function fill(body, values = {}, { html = true } = {}) {
  if (!body) return null;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const has = (k) => values[k] != null && values[k] !== '';
  const missing = (part) => [...part.matchAll(PLACEHOLDER_RE)].some((m) => !has(m[1]));
  const put = (part) => part.replace(PLACEHOLDER_RE, (m, k) => (has(k) ? (html ? esc(values[k]) : String(values[k])) : m));
  const out = html
    ? body.replace(/<(p|li|h[1-6]|blockquote)\b[^>]*>[\s\S]*?<\/\1>/gi, (block) => (missing(block) ? '' : put(block)))
    : body.split('\n').filter((line) => !missing(line)).map(put).join('\n');
  return out.trim() || null;
}

/* ---------- Links ---------- */

async function listLinks() {
  const [rows] = await db.query('SELECT * FROM site_links ORDER BY sort_order, label');
  return rows.filter(visible);
}

async function findLink(id) {
  const [rows] = await db.query('SELECT * FROM site_links WHERE id = ?', [id]);
  if (!rows[0] || !visible(rows[0])) throw new HttpError(404, 'Link nicht gefunden');
  return rows[0];
}

const urlError = (u) => (u && !URL_RE.test(u) ? 'Bitte eine vollständige Adresse (https://…), mailto: oder einen Pfad mit / angeben.' : null);

function readLink(body, existing) {
  const errors = {};
  const system = existing && existing.is_system;
  const v = {
    label: text(body.label),
    url: text(body.url),
    link_key: system ? existing.link_key : (text(body.link_key) || toKey(body.label || '')).toLowerCase(),
  };
  if (!v.label) errors.label = 'Bitte eine Bezeichnung angeben.';
  if (urlError(v.url)) errors.url = urlError(v.url);
  if (!system && (!v.link_key || !KEY_RE.test(v.link_key) || v.link_key.length > 50)) {
    errors.link_key = 'Kleinbuchstaben, Ziffern und Unterstriche, mit einem Buchstaben am Anfang, höchstens 50 Zeichen.';
  }
  Object.assign(errors, lengthErrors(v, { label: 100, url: 500 }));
  const sort = int(body.sort_order, { min: 0, max: 100000 });
  if (sort.error) errors.sort_order = sort.error;
  v.sort_order = sort.value;
  const t = trLink.read(body);
  Object.assign(errors, t.errors);
  for (const [lang, vals] of Object.entries(t.values || {})) {
    if (vals && urlError(vals.url)) errors[`tr_${lang}_url`] = urlError(vals.url);
  }
  return { values: v, errors, trValues: t.values };
}

async function linkKeyTaken(key, exceptId) {
  const [rows] = await db.query('SELECT id FROM site_links WHERE link_key = ? AND id <> ?', [key, exceptId || '']);
  return rows.length > 0;
}

const LINK_FIELDS = ['link_key', 'label', 'url', 'sort_order'];

async function createLink(body, user) {
  const { values, errors, trValues } = readLink(body, null);
  if (!errors.link_key && (await linkKeyTaken(values.link_key))) errors.link_key = 'Diesen Schlüssel gibt es schon.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) {
    const [[r]] = await db.query('SELECT COALESCE(MAX(sort_order), 0) + 10 AS n FROM site_links');
    values.sort_order = Number(r.n);
  }
  const id = crypto.randomUUID();
  await db.query(`INSERT INTO site_links (id, ${LINK_FIELDS.join(', ')}, updated_by_user_id) VALUES (?, ${LINK_FIELDS.map(() => '?').join(', ')}, ?)`,
    [id, ...LINK_FIELDS.map((f) => values[f]), user.id]);
  await trLink.save(db, id, trValues, user.id);
  return id;
}

async function updateLink(id, body, user) {
  const existing = await findLink(id);
  const { values, errors, trValues } = readLink(body, existing);
  if (!errors.link_key && (await linkKeyTaken(values.link_key, id))) errors.link_key = 'Diesen Schlüssel gibt es schon.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (values.sort_order == null) values.sort_order = existing.sort_order;
  await db.query(`UPDATE site_links SET ${LINK_FIELDS.map((f) => `${f} = ?`).join(', ')}, updated_by_user_id = ? WHERE id = ?`,
    [...LINK_FIELDS.map((f) => values[f]), user.id, id]);
  await trLink.save(db, id, trValues, user.id);
}

async function removeLink(id) {
  const l = await findLink(id);
  if (l.is_system) throw new ValidationError({ delete: 'Dieser Link ist vom Backend vorgegeben und lässt sich nicht löschen. Ohne Adresse erscheint er nicht.' });
  await db.query('DELETE FROM site_links WHERE id = ?', [id]);
}

const linkToForm = (l) => ({ label: l.label, url: l.url || '', link_key: l.link_key, sort_order: String(l.sort_order) });

/** Links mit Adresse in einer Sprache: [{ key, label, url }] */
async function links(lang = i18n.MAIN) {
  const rows = await listLinks();
  const t = await trLink.forLang(rows.map((r) => r.id), i18n.pick(lang));
  return rows.map((r) => ({
    key: r.link_key,
    label: (t[r.id] && t[r.id].label) || r.label,
    url: (t[r.id] && t[r.id].url) || r.url || null,
  })).filter((l) => l.url);
}

/** Adresse eines Links in einer Sprache oder null (Modul aus, kein Link, keine Adresse) */
async function linkUrl(key, lang = i18n.MAIN) {
  if (!isEnabled()) return null;
  const l = (await links(lang)).find((x) => x.key === key);
  return l ? l.url : null;
}

/* ---------- Seitenname und Kontakt ---------- */

async function getSettings() {
  const [[r]] = await db.query('SELECT * FROM site_settings WHERE id = 1');
  return r || { id: 1 };
}

function readSettings(body) {
  const errors = {};
  const v = {
    site_name: text(body.site_name),
    contact_name: text(body.contact_name),
    contact_email: text(body.contact_email),
    contact_phone: text(body.contact_phone),
  };
  Object.assign(errors, lengthErrors(v, { site_name: 150, contact_name: 150, contact_email: 255, contact_phone: 50 }));
  if (v.contact_email && !isAddress(v.contact_email)) errors.contact_email = 'Bitte eine gültige E-Mail-Adresse angeben.';
  const t = trSettings.read(body);
  Object.assign(errors, t.errors);
  return { values: v, errors, trValues: t.values };
}

async function saveSettings(body, user) {
  const { values, errors, trValues } = readSettings(body);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  await db.query(
    `INSERT INTO site_settings (id, site_name, contact_name, contact_email, contact_phone, updated_by_user_id) VALUES (1, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE site_name = VALUES(site_name), contact_name = VALUES(contact_name), contact_email = VALUES(contact_email),
       contact_phone = VALUES(contact_phone), updated_by_user_id = VALUES(updated_by_user_id)`,
    [values.site_name, values.contact_name, values.contact_email, values.contact_phone, user.id]);
  await trSettings.save(db, 1, trValues, user.id);
}

const settingsToForm = (s) => ({ site_name: s.site_name || '', contact_name: s.contact_name || '', contact_email: s.contact_email || '', contact_phone: s.contact_phone || '' });

/** Für GET /api/config: { site_name, contact, links, texts } in einer Sprache */
async function publicData(lang) {
  if (!isEnabled()) return {};
  lang = i18n.pick(lang);
  const s = await getSettings();
  const t = (await trSettings.forLang([1], lang))[1] || {};
  const contactName = t.contact_name || s.contact_name || null;
  const contact = contactName || s.contact_email || s.contact_phone
    ? { name: contactName, email: s.contact_email || null, phone: s.contact_phone || null } : null;
  return { site_name: t.site_name || s.site_name || null, contact, links: await links(lang), texts: await texts(lang) };
}

module.exports = {
  FORMATS, trText, trOf, trLink, trSettings, isEnabled,
  listTexts, findText, textLangs, createText, updateText, removeText, textToForm, texts, fill,
  listLinks, findLink, createLink, updateLink, removeLink, linkToForm, links, linkUrl,
  getSettings, saveSettings, settingsToForm, publicData,
};
