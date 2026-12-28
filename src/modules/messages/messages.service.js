const modules = require('../../lib/modules');
const outbox = require('../../lib/outbox');
const mailer = require('../../lib/mailer');
const { richText } = require('../../lib/richtext');
const { text } = require('../../lib/input');
const { HttpError, ValidationError } = require('../../lib/errors');
const files = require('../files');
const repo = require('./messages.repository');
const render = require('./render');
const pdf = require('./pdf');
const { TEMPLATES, byKey, placeholdersFor, registerTemplates } = require('./templates');
const SHIPPED = require('./templates.i18n');
const i18n = require('../../lib/i18n');

const isEnabled = () => modules.isEnabled('messages');
/** Gilt die Vorlage gerade? requires: Modul oder Funktion */
const available = (def) => !!def && (!def.requires || (typeof def.requires === 'function' ? def.requires() : modules.isEnabled(def.requires)));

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

/* ---------- Nachrichten zu Buchungen ---------- */

/**
 * Nachricht nach Vorlage in die Warteschlange stellen. Nichts passiert, wenn das Modul aus ist,
 * die Vorlage abgeschaltet ist oder es keinen Empfänger gibt. → id des Eintrags oder null
 * opts: { extra: Werte für Platzhalter (siehe render.values), userId, force: auch abgeschaltete Vorlage,
 *         invoiceIds: Rechnungen als Anhang (Vorlagen mit pdf: 'invoice') }
 */
async function queueForBooking(key, bookingId, { extra = {}, userId = null, force = false, invoiceIds = [] } = {}) {
  if (!isEnabled()) return null;
  const def = byKey[key];
  if (!available(def) || def.recipient === 'participant') return null;
  const tpl = merge(def, (await repo.templates())[key]);
  if (!tpl.is_active && !force) return null;
  const settings = await repo.settings();
  // An die buchende Person in der Sprache der Buchung, ans Team deutsch
  const b0 = await require('../bookings/bookings.repository').findById(bookingId);
  if (!b0) return null;
  const lang = translatable(def) ? i18n.pick(b0.lang) : i18n.MAIN;
  const data = await render.bookingData(bookingId, lang);
  if (!data) return null;
  const to = def.recipient === 'staff' ? settings.staff_email : data.booking.email;
  if (!to) return null;
  const m = render.renderTemplate({ ...textIn(tpl, lang, lang === i18n.MAIN ? {} : await repo.templateTranslations()), key }, data, settings, extra, lang);
  let attachments = [];
  if (tpl.attach_pdf && def.recipient === 'booker') {
    if (def.pdf === 'invoice') attachments = invoiceIds.map((id) => ({ type: 'invoice_pdf', invoice_id: id }));
    else if (data.booking.status !== 'declined') attachments = [{ type: 'booking_pdf', booking_id: bookingId }];
  }
  // Tickets mit QR-Code als PDF (Bestätigung, Änderung)
  if (def.recipient === 'booker' && TICKET_KEYS.includes(key) && data.tickets && data.tickets.length) attachments.push({ type: 'tickets_pdf', booking_id: bookingId });
  // Antwortadresse an Buchende: der Veranstaltung, sonst Kontakt des Termins bzw. der Veranstaltung, sonst allgemein
  let replyTo = settings.reply_to || null;
  if (def.recipient === 'booker') {
    const [[c]] = await require('../../db/pool').query(
      `SELECT e.reply_to_email, e.contact_email, o.contact_email AS occ_email FROM events e
         LEFT JOIN event_occurrences o ON o.id = ? WHERE e.id = ?`, [b0.occurrence_id || '', b0.event_id]);
    if (c) replyTo = c.reply_to_email || c.occ_email || c.contact_email || replyTo;
  }
  return outbox.enqueue({
    channel: 'email', label: key, refType: 'booking', refId: bookingId, userId,
    payload: {
      to, subject: m.subject, html: m.html, text: m.text, fromName: settings.sender_name || null, replyTo,
      attachments,
    },
  });
}

/** Werte einer Vorlage mit eigenen Platzhaltern; html-Werte sind Blöcke */
const setValues = (v, settings) => ({ text: { absender: settings.sender_name || '', ...v.text }, html: v.html, blocks: new Set(Object.keys(v.html)) });

/** Nachricht nach einer Vorlage aus registerTemplates einreihen. id: Datensatz des Moduls → id des Eintrags oder null */
async function queueTemplate(key, id, { userId = null } = {}) {
  const def = byKey[key];
  if (!isEnabled() || !available(def) || !def.set) return null;
  const tpl = merge(def, (await repo.templates())[key]);
  if (!tpl.is_active) return null;
  const settings = await repo.settings();
  const staff = def.recipient === 'staff';
  const data = await def.set.load(id, { staff });
  const to = staff ? settings.staff_email : data && data.to;
  if (!data || !to) return null;
  const { lang } = data;
  const t = textIn(tpl, lang, lang === i18n.MAIN ? {} : await repo.templateTranslations());
  const m = render.renderValues(t, setValues(data.values, settings), settings, lang);
  return outbox.enqueue({
    channel: 'email', label: key, refType: def.set.refType, refId: id, userId,
    payload: { to, subject: m.subject, html: m.html, text: m.text, fromName: settings.sender_name || null, replyTo: (staff && data.to) || settings.reply_to || null, attachments: [] },
  });
}

const TICKET_KEYS = ['booking_confirmed', 'request_confirmed', 'booking_changed'];

/**
 * Ticket an eine teilnehmende Person (Vorlage participant_ticket): QR-Code eingebettet, Ticket als PDF.
 * code: Code aus lib/codes (target participant). → id des Eintrags oder null
 */
async function queueForParticipant(bookingId, code, { userId = null } = {}) {
  if (!isEnabled()) return null;
  const key = 'participant_ticket';
  const def = byKey[key];
  if (!available(def)) return null;
  const tpl = merge(def, (await repo.templates())[key]);
  if (!tpl.is_active) return null;
  const b0 = await require('../bookings/bookings.repository').findById(bookingId);
  if (!b0) return null;
  const lang = i18n.pick(b0.lang);
  const data = await render.bookingData(bookingId, lang);
  const p = data && data.participants.find((x) => x.id === code.target_id);
  if (!p || !p.email || !mailer.isAddress(p.email)) return null;
  const settings = await repo.settings();
  const cid = `qr-${code.id}@ticket`;
  const ticket = `<p><img src="cid:${cid}" width="220" height="220" alt="QR-Code" style="display:block;width:220px;height:220px"></p>`
    + `<p style="color:#666;font-size:12px">${escHtml(i18n.t(lang, 'ticket.mail_code', { code: code.token }))}</p>`;
  const m = render.renderTemplate({ ...textIn(tpl, lang, lang === i18n.MAIN ? {} : await repo.templateTranslations()), key }, data, settings,
    { teilnehmer_vorname: p.first_name, teilnehmer_nachname: p.last_name, html: { ticket } }, lang);
  const attachments = [{ type: 'code_qr', token: code.token, cid }];
  if (tpl.attach_pdf) attachments.push({ type: 'tickets_pdf', booking_id: bookingId, only: [code.id] });
  const [[c]] = await require('../../db/pool').query('SELECT e.reply_to_email, e.contact_email FROM events e WHERE e.id = ?', [b0.event_id]);
  return outbox.enqueue({
    channel: 'email', label: key, refType: 'booking', refId: bookingId, userId,
    payload: { to: p.email, subject: m.subject, html: m.html, text: m.text, fromName: settings.sender_name || null,
      replyTo: (c && (c.reply_to_email || c.contact_email)) || settings.reply_to || null, attachments },
  });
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

/** PDF einer Buchung → { filename, content } */
async function bookingPdf(bookingId) {
  const data = await render.bookingData(bookingId);
  if (!data) throw new HttpError(404, 'Buchung nicht gefunden');
  return { filename: pdf.pdfFilename(data.booking), content: await pdf.bookingPdf(data, await repo.settings()) };
}

// Weitere Arten von Anhängen anderer Module: type → async (anhang) → { filename, content, contentType }
const attachmentMakers = {};
const registerAttachment = (type, fn) => { attachmentMakers[type] = fn; };

/** Zusteller für den Kanal email. Anhänge werden beim Versand erzeugt. */
async function deliverEmail(p) {
  const attachments = [];
  for (const a of p.attachments || []) {
    if (a.type === 'booking_pdf') {
      const f = await bookingPdf(a.booking_id);
      attachments.push({ filename: f.filename, content: f.content, contentType: 'application/pdf' });
    } else if (a.type === 'invoice_pdf') {
      // Gespeichertes PDF der Rechnung (Modul invoices); fehlt es, ist das ein dauerhafter Fehler
      const f = await require('../invoices/invoices.service').pdfFile(a.invoice_id).catch(() => null);
      if (!f) throw Object.assign(new Error('Rechnung für den Anhang nicht gefunden.'), { permanent: true });
      attachments.push({ filename: f.filename, content: f.content, contentType: 'application/pdf' });
    } else if (a.type === 'tickets_pdf') {
      const f = await require('../bookings/booking-tickets').pdfFile(a.booking_id, { only: a.only || null });
      if (f) attachments.push(f);
    } else if (a.type === 'code_qr') {
      // QR-Code als eingebettetes Bild (cid), nicht als data:-Link (sperren viele Mailprogramme)
      attachments.push({ filename: 'qr.png', content: await require('../../lib/codes').qrPng(a.token, 440), contentType: 'image/png', cid: a.cid });
    } else if (attachmentMakers[a.type]) {
      attachments.push(await attachmentMakers[a.type](a));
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

// Beispieldaten, solange es keine Buchung gibt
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
  url: '(Link zur Buchung)',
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
  const latest = await repo.latestBookingId();
  const data = latest ? await render.bookingData(latest, tpl.lang) : { ...SAMPLE, lang: tpl.lang };
  // Beispiel-QR-Code statt des eingebetteten Bilds (cid: zeigt nur ein Mailprogramm an)
  const qr = await sampleQr();
  const extra = { ...SAMPLE_EXTRA, html: { ...SAMPLE_EXTRA.html, ticket: qr } };
  const m = render.renderTemplate(t, data, settings, extra, tpl.lang);
  return { subject: m.subject, html: m.html, source: latest ? `mit der letzten Buchung ${data.booking.number}` : 'mit Beispieldaten' };
}

/** Vorlagen, die sich in der Buchung von Hand senden lassen (ohne die, die einen Anlass brauchen) */
const manualKeys = (key) => {
  const def = byKey[key];
  return !!def && !def.set && def.recipient === 'booker' && !['proof_rejected', 'occurrence_cancelled'].includes(key) && def.pdf !== 'invoice';
};

/* ---------- Auslöser ---------- */

const CREATED = { confirmed: 'booking_confirmed', received: 'booking_received', requested: 'request_received', waitlisted: 'waitlisted' };

const escHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * Was geändert wurde, als HTML ({{aenderung}}). change: aus booking.changed bzw. { type: 'booking_cancelled' };
 * staff: Text fürs Team (deutsch, mit Hinweis auf Erstattung per Überweisung)
 */
function changeHtml(change, lang, { staff = false, bookingLang = lang } = {}) {
  const T = (key, vars) => escHtml(i18n.t(lang, key, vars));
  const money = (c) => require('../bookings/bookings.service').money(c, bookingLang);
  const lines = [];
  if (change.type === 'participant_updated') lines.push(change.nameChanged ? T('manage.change.replaced', { before: change.before, after: change.after }) : T('manage.change.updated', { name: change.after }));
  if (change.type === 'participant_cancelled') lines.push(T('manage.change.person_cancelled', { name: change.name }));
  if (change.type === 'booking_cancelled') lines.push(T(change.withdrawn ? 'manage.change.request_withdrawn' : 'manage.change.booking_cancelled'));
  if (change.refundOnline) lines.push(T(staff ? 'manage.change.refund_online_staff' : 'manage.change.refund_online', { amount: money(change.refundOnline) }));
  if (change.refundManual) lines.push(T(staff ? 'manage.change.refund_manual_staff' : 'manage.change.refund_manual', { amount: money(change.refundManual) }));
  return lines.map((l) => `<p>${l}</p>`).join('');
}

const handlers = {
  async 'booking.created'({ id, status, source, notify, userId, eventRequest }) {
    // Wartet auf die Online-Zahlung: Mails erst, wenn bezahlt ist (booking.confirmed mit via: 'payment')
    if (status === 'pending') return;
    const key = eventRequest ? 'event_request_received' : CREATED[status];
    if (key && notify !== false) await queueForBooking(key, id, userId ? { userId } : undefined);
    // In der Verwaltung angelegt: das Team weiß es schon
    if (source !== 'admin') await queueForBooking('staff_new_booking', id);
  },
  async 'booking.confirmed'({ id, from, notify, userId, via }) {
    const paidNow = via === 'payment' && ['pending', 'expired'].includes(from);
    if (paidNow) await queueForBooking('staff_new_booking', id);
    if (notify === false) return;
    await queueForBooking(['requested', 'waitlisted'].includes(from) ? 'request_confirmed' : 'booking_confirmed', id, { userId });
  },
  async 'booking.expired'({ id }) {
    await queueForBooking('payment_expired', id);
  },
  async 'booking.declined'({ id, from, notify, userId }) {
    if (notify !== false) await queueForBooking(from === 'received' ? 'booking_declined' : 'request_declined', id, { userId });
  },
  async 'booking.cancelled'({ id, notify, userId, by, from, refundOnline, refundManual, occurrenceCancelled, refunded }) {
    if (notify !== false && occurrenceCancelled) {
      // Termin abgesagt: eigene Vorlage; Online-Erstattung nur nennen, wenn sie eingereiht ist
      const b = await require('../bookings/bookings.repository').findById(id);
      if (b) await queueForBooking('occurrence_cancelled', id, { userId, extra: { html: { erstattung: changeHtml({ refundOnline: refunded ? refundOnline : 0, refundManual }, i18n.pick(b.lang)) } } });
    } else if (notify !== false) await queueForBooking('booking_cancelled', id, { userId });
    // Selbst storniert bzw. Anfrage zurückgezogen: Hinweis ans Team
    if (by === 'booker') {
      await queueForBooking('staff_booking_changed', id, { extra: { html: { aenderung: changeHtml({ type: 'booking_cancelled', withdrawn: from !== 'confirmed', refundOnline, refundManual }, i18n.MAIN, { staff: true, bookingLang: i18n.MAIN }) } } });
    }
  },
  async 'booking.changed'({ id, change, by, notify, userId }) {
    const b = await require('../bookings/bookings.repository').findById(id);
    if (!b) return;
    const lang = i18n.pick(b.lang);
    if (notify !== false) await queueForBooking('booking_changed', id, { userId, extra: { html: { aenderung: changeHtml(change, lang) } } });
    if (by === 'booker') {
      await queueForBooking('staff_booking_changed', id, { extra: { html: { aenderung: changeHtml(change, i18n.MAIN, { staff: true, bookingLang: i18n.MAIN }) } } });
    }
  },
  /** Neue Tickets (booking-tickets): an die Personen schicken, wenn die Buchungsart das will */
  async 'tickets.issued'({ bookingId, codeIds, mail }) {
    if (!mail) return;
    const codes = require('../../lib/codes');
    const b = await require('../bookings/bookings.repository').findById(bookingId);
    if (!b) return;
    const participants = await require('../bookings/bookings.repository').participantsFor(bookingId);
    for (const id of codeIds) {
      const code = await codes.byId(id);
      const p = code && code.target_type === 'participant' && participants.find((x) => x.id === code.target_id);
      // Die buchende Person bekommt ihre Tickets mit der Bestätigung
      if (!p || !p.email || p.is_booker || p.email.toLowerCase() === String(b.email || '').toLowerCase()) continue;
      if (await queueForParticipant(bookingId, code)) await codes.markSent(require('../../db/pool'), code.id);
    }
  },
  async 'proof.rejected'({ id, bookingId, notify, userId }) {
    if (notify === false || !modules.isEnabled('requirements')) return;
    const proof = await require('../requirements/requirements.repository').findProof(id);
    if (!proof) return;
    const data = await render.bookingData(bookingId);
    const p = data && data.participants.find((x) => x.id === proof.participant_id);
    await queueForBooking('proof_rejected', bookingId, {
      userId, extra: { nachweis: proof.label, person: p ? `${p.first_name} ${p.last_name}` : '', grund: proof.review_note || '' },
    });
  },
};

/** Aufgabe: an fehlende Nachweise erinnern (einmal je Nachweis) */
async function remindProofs() {
  if (!isEnabled() || !modules.isEnabled('requirements') || !modules.isEnabled('bookings')) return;
  const settings = await repo.settings();
  if (settings.reminder_days == null) return;
  const def = merge(byKey.proof_reminder, (await repo.templates()).proof_reminder);
  if (!def.is_active) return;
  for (const g of await repo.proofsToRemind(settings.reminder_days)) {
    await queueForBooking('proof_reminder', g.booking_id);
    await repo.markReminded(g.ids);
  }
}

module.exports = {
  registerAttachment, registerTemplates, queueTemplate,
  isEnabled, listTemplates, getTemplate, allPlaceholdersFor, toForm, readTemplate, saveTemplate, resetTemplate,
  getTemplateIn, translationStates, saveTemplateTranslation, resetTemplateTranslation, translatable,
  getSettings, settingsToForm, saveSettings, queueForBooking, queueForParticipant, bookingPdf, deliverEmail, sendTest, preview,
  handlers, remindProofs, placeholdersFor, manualKeys, viewHtml, attachmentLabels,
};
