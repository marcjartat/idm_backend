const config = require('../../config');
const modules = require('../../lib/modules');
const outbox = require('../../lib/outbox');
const mailer = require('../../lib/mailer');
const { richText } = require('../../lib/richtext');
const { text } = require('../../lib/input');
const { HttpError, ValidationError } = require('../../lib/errors');
const files = require('../files');
const repo = require('./messages.repository');
const render = require('./render');
const { orderData } = require('./order-data');
const orders = require('../orders/orders.repository');
const { TEMPLATES, byKey, placeholdersFor, registerTemplates } = require('./templates');
const SHIPPED = require('./templates.i18n');
const i18n = require('../../lib/i18n');

const isEnabled = () => modules.isEnabled('messages');
/** Gilt die Vorlage gerade? module: Modul, zu dem sie gehört; requires: Modul oder Funktion */
const available = (def) => !!def && (!def.module || modules.isEnabled(def.module)) && (!def.requires || (typeof def.requires === 'function' ? def.requires() : modules.isEnabled(def.requires)));

/* ---------- Vorlagen ---------- */

/** Vorlage samt Standard: { ...Definition, subject, body, attach_pdf, is_active, edited } */
function merge(def, own) {
  return {
    ...def,
    subject: own ? own.subject : def.subject,
    body: own ? own.body : def.body,
    attach_pdf: own ? own.attach_pdf : def.attachPdf,
    is_active: own ? own.is_active : true,
    edited: !!own,
    updated_at: own ? own.updated_at : null,
    updated_by_name: own ? own.updated_by_name : null,
  };
}

/** Vorlagen, die gerade gelten (ohne die von ausgeschalteten Modulen) */
async function listTemplates() {
  const own = await repo.templates();
  return TEMPLATES.filter(available).map((t) => merge(t, own[t.key]));
}

async function getTemplate(key) {
  const def = byKey[key];
  if (!available(def)) throw new HttpError(404, 'Vorlage nicht gefunden');
  const own = await repo.templates();
  return merge(def, own[key]);
}

const toForm = (t) => ({ subject: t.subject, body: t.body, attach_pdf: t.attach_pdf ? '1' : '', is_active: t.is_active ? '1' : '' });

/** extra: Schlüssel der Platzhalter anderer Module (render.dynamicPlaceholders) */
function readTemplate(key, body, extra = []) {
  const errors = {};
  const v = {
    subject: text(body.subject), body: richText(body.body),
    attach_pdf: body.attach_pdf === '1', is_active: body.is_active === '1',
  };
  if (!v.subject) errors.subject = 'Bitte einen Betreff angeben.';
  else if (v.subject.length > 255) errors.subject = 'Höchstens 255 Zeichen.';
  if (!v.body) errors.body = 'Bitte einen Text angeben.';
  else if (v.body.length > 100000) errors.body = 'Der Text ist zu lang.';
  const allowed = new Set([...placeholdersFor(key).map((p) => p.key), ...extra]);
  const wrong = render.usedPlaceholders(`${v.subject || ''} ${v.body || ''}`).filter((k) => !allowed.has(k));
  if (wrong.length) errors.placeholders = `Unbekannte oder hier nicht verfügbare Platzhalter: ${wrong.map((k) => `{{${k}}}`).join(', ')}`;
  return { values: v, errors };
}

/** Platzhalter anderer Module; sie gehören zu Buchungen, nicht zu Vorlagen mit eigenen Platzhaltern */
const dynamicFor = async (key) => (byKey[key] && byKey[key].set ? [] : render.dynamicPlaceholders());

/** Schlüssel der Platzhalter anderer Module */
const dynamicKeys = async (key) => (await dynamicFor(key)).map((p) => p.key);

/** Platzhalter einer Vorlage samt denen anderer Module (für die Liste im Formular) */
const allPlaceholdersFor = async (key) => [...placeholdersFor(key), ...(await dynamicFor(key))];

async function saveTemplate(key, body, user) {
  await getTemplate(key);
  const r = readTemplate(key, body, await dynamicKeys(key));
  if (Object.keys(r.errors).length) throw new ValidationError(r.errors);
  await repo.saveTemplate(key, r.values, user.id);
}

async function resetTemplate(key) {
  await getTemplate(key);
  await repo.deleteTemplate(key);
}

/* ---------- Vorlagen in anderen Sprachen ---------- */

// Nachrichten ans Team bleiben deutsch
const translatable = (def) => def.recipient === 'booker' || def.recipient === 'participant';
const shipped = (key, lang) => {
  const from = byKey[key] && byKey[key].set ? byKey[key].set.shipped : SHIPPED;
  return (from && from[lang] && from[lang][key]) || null;
};

/**
 * Text einer Vorlage in einer Sprache: eigener Text, sonst mitgeliefert, sonst Deutsch.
 * tpl: die deutsche Vorlage (merge); trs: repo.templateTranslations()
 * → { subject, body, source: own | shipped | main, updated_at, updated_by_name }
 */
function textIn(tpl, lang, trs) {
  if (lang === i18n.MAIN || !translatable(tpl)) return { subject: tpl.subject, body: tpl.body, source: 'main' };
  const own = trs[tpl.key] && trs[tpl.key][lang];
  if (own) return { subject: own.subject, body: own.body, source: 'own', updated_at: own.updated_at, updated_by_name: own.updated_by_name };
  const s = shipped(tpl.key, lang);
  if (s) return { subject: s.subject, body: s.body, source: 'shipped' };
  return { subject: tpl.subject, body: tpl.body, source: 'main' };
}

/** Vorlage für die Verwaltung in einer Sprache: { ...tpl, lang, text: textIn(…), hasShipped } */
async function getTemplateIn(key, lang) {
  const tpl = await getTemplate(key);
  if (lang === i18n.MAIN || !translatable(tpl)) return { ...tpl, lang: i18n.MAIN, text: textIn(tpl, i18n.MAIN, {}), hasShipped: false };
  return { ...tpl, lang, text: textIn(tpl, lang, await repo.templateTranslations()), hasShipped: !!shipped(key, lang) };
}

/** Stand je Sprache für die Liste: { <key>: [{ lang, state: complete (eigener oder mitgelieferter Text) | missing }] } */
async function translationStates() {
  const trs = await repo.templateTranslations();
  const out = {};
  for (const t of TEMPLATES) {
    if (!translatable(t)) continue;
    out[t.key] = i18n.others().map((lang) => ({ lang, state: (trs[t.key] && trs[t.key][lang]) || shipped(t.key, lang) ? 'complete' : 'missing' }));
  }
  return out;
}

/** Text einer anderen Sprache speichern; gleich wie der mitgelieferte Text = nichts Eigenes speichern */
async function saveTemplateTranslation(key, lang, body, user) {
  const tpl = await getTemplate(key);
  if (lang === i18n.MAIN || !i18n.isActive(lang) || !translatable(tpl)) throw new HttpError(404, 'Sprache nicht gefunden');
  const r = readTemplate(key, body, await dynamicKeys(key));
  delete r.errors.attach_pdf;
  if (Object.keys(r.errors).length) throw new ValidationError(r.errors);
  const s = shipped(key, lang);
  if (s && s.subject === r.values.subject && richText(s.body) === r.values.body) await repo.deleteTemplateTranslation(key, lang);
  else await repo.saveTemplateTranslation(key, lang, r.values, user.id);
}

async function resetTemplateTranslation(key, lang) {
  await getTemplate(key);
  await repo.deleteTemplateTranslation(key, lang);
}

/* ---------- Einstellungen ---------- */

const getSettings = () => repo.settings();

const settingsToForm = (s) => ({
  sender_name: s.sender_name || '', reply_to: s.reply_to || '', staff_email: s.staff_email || '',
  reminder_days: s.reminder_days == null ? '' : String(s.reminder_days), address: s.address || '', footer: s.footer || '',
});

/** body: Formular; upload: Logo (multer) oder undefined */
async function saveSettings(body, upload, user) {
  const errors = {};
  const v = {
    sender_name: text(body.sender_name), reply_to: text(body.reply_to), staff_email: text(body.staff_email),
    address: text(body.address), footer: richText(body.footer),
  };
  if (v.sender_name && v.sender_name.length > 100) errors.sender_name = 'Höchstens 100 Zeichen.';
  for (const k of ['reply_to', 'staff_email']) if (v[k] && !mailer.isAddress(v[k])) errors[k] = 'Bitte eine einzelne gültige E-Mail-Adresse angeben.';
  if (v.address && v.address.length > 1000) errors.address = 'Höchstens 1000 Zeichen.';
  if (v.footer && v.footer.length > 5000) errors.footer = 'Die Fußzeile ist zu lang.';
  const days = text(body.reminder_days);
  if (!days) v.reminder_days = null;
  else if (!/^\d+$/.test(days) || Number(days) > 60) errors.reminder_days = 'Bitte eine Zahl von 0 bis 60 angeben oder leer lassen.';
  else v.reminder_days = Number(days);
  if (upload && !['image/png', 'image/jpeg'].includes(upload.mimetype) && !/\.(png|jpe?g)$/i.test(upload.originalname)) errors.logo = 'Das Logo bitte als PNG oder JPG.';
  if (Object.keys(errors).length) throw new ValidationError(errors);

  const old = await repo.settings();
  if (upload) {
    const id = await files.createImage(upload, user.id, { title: 'Logo' }).catch((err) => {
      if (err instanceof ValidationError) throw new ValidationError({ logo: err.errors.upload || 'Das Bild ließ sich nicht lesen.' });
      throw err;
    });
    const f = await files.findById(id);
    if (!['image/png', 'image/jpeg'].includes(f.mime_type)) {
      await files.deleteIfUnreferenced(id);
      throw new ValidationError({ logo: 'Das Logo bitte als PNG oder JPG.' });
    }
    v.logo_file_id = id;
  } else if (body.remove_logo === '1') v.logo_file_id = null;
  await repo.saveSettings(v, user.id);
  if (v.logo_file_id !== undefined && old.logo_file_id && old.logo_file_id !== v.logo_file_id) await files.deleteIfUnreferenced(old.logo_file_id);
}

/* ---------- Einreihen ---------- */

/** Vorlage, wenn sie jetzt gilt und eingeschaltet ist → { def, tpl, settings } oder null. force: auch abgeschaltete Vorlage */
async function ready(key, { force = false } = {}) {
  const def = byKey[key];
  if (!isEnabled() || !available(def)) return null;
  const tpl = merge(def, (await repo.templates())[key]);
  if (!tpl.is_active && !force) return null;
  return { def, tpl, settings: await repo.settings() };
}

/** Text einer Vorlage in einer Sprache → { subject, body, source } */
const localized = async (tpl, lang) => textIn(tpl, lang, lang === i18n.MAIN ? {} : await repo.templateTranslations());

/** Fertige Mail in die Warteschlange. m: aus render; → id des Eintrags */
const enqueue = (key, m, { to, replyTo, attachments = [], settings, refType, refId, userId = null }) => outbox.enqueue({
  channel: 'email', label: key, refType, refId, userId,
  payload: { to, subject: m.subject, html: m.html, text: m.text, fromName: settings.sender_name || null, replyTo, attachments },
});

const invoiceAttachments = (ids) => ids.map((id) => ({ type: 'invoice_pdf', invoice_id: id }));

// Module mit eigenen Angaben für Mails zu ihren Positionen: Positionsart → async (key, itemId, opts) → id oder null
const orderMails = {};
const registerOrderMail = (kind, fn) => { orderMails[kind] = fn; };

/**
 * Nachricht zu einem Auftrag (z. B. Rechnung). Besteht er aus einer Position, deren Modul mehr weiß, übernimmt dieses.
 * opts: { extra: Werte für Platzhalter (siehe render.values), userId, force, invoiceIds: Rechnungen als Anhang } → id oder null
 */
async function queueForOrder(key, orderId, { extra = {}, userId = null, force = false, invoiceIds = [] } = {}) {
  const items = await orders.itemsFor(orderId);
  const managed = require('../orders/flow').isManaged(await orders.findById(orderId));
  // Aufträge aus dem Warenkorb: eigene Texte, ohne Termin und „Ihre Buchung“ (orders/mails)
  if (managed && byKey[`order_${key}`]) return queueTemplate(`order_${key}`, orderId, { userId, force, context: { extra, invoiceIds } });
  if (items.length === 1 && orderMails[items[0].kind] && !managed) return orderMails[items[0].kind](key, items[0].id, { extra, userId, force, invoiceIds });
  const r = await ready(key, { force });
  if (!r || r.def.set || r.def.recipient === 'participant') return null;
  const staff = r.def.recipient === 'staff';
  const data = await orderData(orderId, staff ? i18n.MAIN : null);
  const to = staff ? r.settings.staff_email : data && data.booking.email;
  if (!data || !to) return null;
  const m = render.renderTemplate({ ...(await localized(r.tpl, data.lang)), key }, data, r.settings, extra, data.lang);
  return enqueue(key, m, {
    to, replyTo: (staff && data.booking.email) || r.settings.reply_to || null, settings: r.settings, refType: 'order', refId: orderId, userId,
    attachments: r.tpl.attach_pdf && r.def.pdf === 'invoice' ? invoiceAttachments(invoiceIds) : [],
  });
}

/** Werte einer Vorlage mit eigenen Platzhaltern; html-Werte sind Blöcke */
const setValues = (v, settings) => ({ text: { absender: settings.sender_name || '', ...v.text }, html: v.html, blocks: new Set(Object.keys(v.html)) });

/** Nachricht nach einer Vorlage aus registerTemplates einreihen. id: Datensatz des Moduls, context: weitere Angaben für load (kann attachments liefern) → id des Eintrags oder null */
async function queueTemplate(key, id, { userId = null, force = false, context = {} } = {}) {
  const r = await ready(key, { force });
  if (!r || !r.def.set) return null;
  const { def, tpl, settings } = r;
  const staff = def.recipient === 'staff';
  const data = await def.set.load(id, { ...context, staff, key, attachPdf: !!tpl.attach_pdf });
  const to = staff ? settings.staff_email : data && data.to;
  if (!data || !to) return null;
  const { lang } = data;
  const t = await localized(tpl, lang);
  const m = render.renderValues({ ...t, body: render.withAutoBlocks(t.body, key, def.autoBlocks) }, setValues(data.values, settings), settings, lang);
  return enqueue(key, m, { to, replyTo: (staff && data.to) || settings.reply_to || null, settings, attachments: data.attachments || [], refType: def.set.refType, refId: id, userId });
}

/** QR-Code als data:-Bild für Ansichten in der Verwaltung */
async function qrDataUri(token) {
  return `data:image/svg+xml;base64,${Buffer.from(await require('../../lib/codes').qrSvg(token)).toString('base64')}`;
}
/** {{ticket}} in der Vorschau: Beispiel-Code (führt nirgends hin) */
async function sampleQr() {
  return `<p><img src="${await qrDataUri('BEISPIEL')}" width="220" height="220" alt="QR-Code" style="display:block;width:220px;height:220px"></p>`
    + '<p style="color:#666;font-size:12px">Beispiel – in der Mail steht hier der QR-Code der Person.</p>';
}

/**
 * HTML einer Nachricht für die Ansicht im Versandprotokoll: eingebettete QR-Codes (cid:) als data:-Bild,
 * damit sie im Browser sichtbar sind. Die Mail selbst bleibt unverändert.
 */
async function viewHtml(p) {
  let html = p.html || '';
  for (const a of p.attachments || []) {
    if (a.type === 'code_qr' && a.cid && a.token) html = html.split(`cid:${a.cid}`).join(await qrDataUri(a.token));
  }
  return html;
}

/** Anhänge einer Nachricht in Worten (Versandprotokoll) */
const ATTACHMENT_LABELS = { booking_pdf: 'PDF der Buchung', invoice_pdf: 'Rechnung als PDF', tickets_pdf: 'Tickets als PDF', code_qr: 'QR-Code (im Text eingebettet)', voucher_pdf: 'Gutschein als PDF' };
const attachmentLabels = (p) => [...new Set((p.attachments || []).map((a) => ATTACHMENT_LABELS[a.type] || a.type))];

// Weitere Arten von Anhängen anderer Module: type → async (anhang) → { filename, content, contentType } oder null (nichts anzuhängen)
const attachmentMakers = {};
const registerAttachment = (type, fn) => { attachmentMakers[type] = fn; };

/** Zusteller für den Kanal email. Anhänge werden beim Versand erzeugt. */
async function deliverEmail(p) {
  const attachments = [];
  for (const a of p.attachments || []) {
    if (a.type === 'invoice_pdf') {
      // Gespeichertes PDF der Rechnung (Modul invoices); fehlt es, ist das ein dauerhafter Fehler
      const f = await require('../invoices/invoices.service').pdfFile(a.invoice_id).catch(() => null);
      if (!f) throw Object.assign(new Error('Rechnung für den Anhang nicht gefunden.'), { permanent: true });
      attachments.push({ filename: f.filename, content: f.content, contentType: 'application/pdf' });
    } else if (a.type === 'code_qr') {
      // QR-Code als eingebettetes Bild (cid), nicht als data:-Link (sperren viele Mailprogramme)
      attachments.push({ filename: 'qr.png', content: await require('../../lib/codes').qrPng(a.token, 440), contentType: 'image/png', cid: a.cid });
    } else if (attachmentMakers[a.type]) {
      const f = await attachmentMakers[a.type](a);
      if (f) attachments.push(f);
    }
  }
  await mailer.send({ ...p, attachments });
}

/** Testmail an eine Adresse (direkt, ohne Warteschlange) */
async function sendTest(to) {
  const addr = text(to);
  if (!mailer.isAddress(addr)) throw new ValidationError({ test_to: 'Bitte eine gültige E-Mail-Adresse angeben.' });
  const settings = await repo.settings();
  const body = '<p>Das ist eine Testnachricht aus der Verwaltung. Wenn Sie sie lesen, funktioniert der Versand.</p>';
  try {
    await mailer.send({ to: addr, subject: 'Testnachricht', html: render.wrapMail(body, settings), text: render.htmlToText(body), fromName: settings.sender_name, replyTo: settings.reply_to });
  } catch (err) {
    throw new ValidationError({ test_to: `Versand fehlgeschlagen: ${String(err.message).slice(0, 300)}` });
  }
}

/* ---------- Vorschau ---------- */

// Echte Daten für die Vorschau, z. B. die letzte Buchung: async (lang) → { data, source } oder null
let previewSource = null;
const registerPreviewSource = (fn) => { previewSource = fn; };

// Beispieldaten, solange es keine gibt
const SAMPLE = {
  booking: {
    id: '00000000-0000-4000-8000-000000000000', number: 'B-2026-00042', status: 'confirmed', kind: 'booking', quantity: 2,
    first_name: 'Maria', last_name: 'Muster', company: 'Muster GmbH', email: 'maria@example.com',
    street: 'Musterstraße 1', postal_code: '1010', city: 'Wien', country: 'AT', created_at: new Date(),
    event_title: 'Beispielveranstaltung', first_date: '2027-03-09', last_date: '2027-03-10',
    total_cents: 48000, payment_status: 'open', access_token: 'beispiel',
  },
  participants: [{ id: 'p1', first_name: 'Maria', last_name: 'Muster' }, { id: 'p2', first_name: 'Max', last_name: 'Beispiel' }],
  salutation: { key: 'frau', label: 'Frau', greeting: 'Sehr geehrte Frau {nachname}' },
  items: [
    { label: 'Teilnahme Maria Muster', persons: 1, unit: 'piece', quantity: 1, total_cents: 24000 },
    { label: 'Teilnahme Max Beispiel', persons: 1, unit: 'piece', quantity: 1, total_cents: 24000 },
  ],
  taxes: [{ rate: 20, gross: 48000, tax: 8000 }],
  sessions: [
    { session_date: '2027-03-09', time_mode: 'timed', start_time: '09:00', end_time: '17:00' },
    { session_date: '2027-03-10', time_mode: 'timed', start_time: '09:00', end_time: '13:00' },
  ],
  locations: ['Schulungszentrum Wien'],
  proofs: [{ label: 'Kälteschein Kategorie A', participant_id: 'p2', due_date: '2027-03-02', status: 'open' }],
  answers: '<ul><li>Kundennummer: 12345</li></ul><p><b>Max Beispiel:</b></p><ul><li>Essenswünsche: Vegetarisch</li></ul>',
  url: '(Link zur Buchung)', adminUrl: `${config.publicUrl}/admin/bookings/00000000-0000-4000-8000-000000000000`,
};
const SAMPLE_EXTRA = {
  nachweis: 'Kälteschein Kategorie A', person: 'Max Beispiel', grund: 'Die Datei ist nicht lesbar.',
  rechnungsnummer: 'R-2026-00042', rechnungsbetrag: '€ 480,00', faellig_am: '20.12.2026',
  teilnehmer_vorname: 'Max', teilnehmer_nachname: 'Beispiel',
  html: { ticket: '<p>[QR-Code des Tickets]</p>', erstattung: '<p>Den Betrag von € 480,00 erstatten wir auf Ihr Zahlungsmittel.</p>', aenderung: '<p>Max Beispiel ist storniert. Den Betrag von € 240,00 erstatten wir auf Ihr Zahlungsmittel.</p>', zahlungsinfo: '<p>Bitte überweisen Sie <b>€ 480,00</b> bis <b>20.12.2026</b> auf das Konto IBAN AT00 0000 0000 0000 0000 (BIC XXXXATWW), Zahlungsreferenz <b>R-2026-00042</b>.</p>' },
};

/** Vorschau einer Vorlage (optional mit ungespeicherten Formularwerten) in einer Sprache → { subject, html, source } */
async function preview(key, form = null, lang = i18n.MAIN) {
  const tpl = await getTemplateIn(key, lang);
  const t = form ? { subject: text(form.subject) || '', body: richText(form.body) || '' } : tpl.text;
  const settings = await repo.settings();
  if (tpl.set) {
    const m = render.renderValues(t, setValues(tpl.set.sample(tpl.lang), settings), settings, tpl.lang);
    return { subject: m.subject, html: m.html, source: 'mit Beispieldaten' };
  }
  const real = previewSource ? await previewSource(tpl.lang) : null;
  const data = real ? real.data : { ...SAMPLE, lang: tpl.lang, statusText: tpl.lang === i18n.MAIN ? 'Bestätigt' : i18n.t(tpl.lang, 'booking.status.confirmed') };
  // Beispiel-QR-Code statt des eingebetteten Bilds (cid: zeigt nur ein Mailprogramm an)
  const qr = await sampleQr();
  const extra = { ...SAMPLE_EXTRA, html: { ...SAMPLE_EXTRA.html, ticket: qr } };
  const m = render.renderTemplate(t, data, settings, extra, tpl.lang);
  return { subject: m.subject, html: m.html, source: real ? real.source : 'mit Beispieldaten' };
}

module.exports = {
  registerAttachment, registerTemplates, queueTemplate, ready, localized, enqueue, invoiceAttachments, registerOrderMail, queueForOrder, registerPreviewSource,
  isEnabled, listTemplates, getTemplate, allPlaceholdersFor, toForm, readTemplate, saveTemplate, resetTemplate,
  getTemplateIn, translationStates, saveTemplateTranslation, resetTemplateTranslation, translatable,
  getSettings, settingsToForm, saveSettings, deliverEmail, sendTest, preview,
  placeholdersFor, viewHtml, attachmentLabels,
};
