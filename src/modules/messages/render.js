const config = require('../../config');
const i18n = require('../../lib/i18n');
const modules = require('../../lib/modules');
const time = require('../../lib/time');
const bookingRepo = require('../bookings/bookings.repository');
const bookingService = require('../bookings/bookings.service');
const repo = require('./messages.repository');
const { PLACEHOLDERS } = require('./templates');

// Platzhalter füllen und die E-Mail drumherum bauen.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);

const TOKEN_RE = /\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g;
const BLOCKS = new Set(PLACEHOLDERS.filter((p) => p.block).map((p) => p.key));

/* ---------- Platzhalter anderer Module ---------- */

// Module melden weitere Platzhalter an, z. B. Inhaltsfelder der Veranstaltung ({{feld_preis}}):
// registerPlaceholders({ module, async list() → [{ key, label, block }], async values(booking, lang) → { [key]: Text oder { html } } })
// Ein Wert { html } ist ein Block (formatierter Text), sonst reiner Text. Ist das Modul aus, fehlen die Platzhalter.
const providers = [];
const registerPlaceholders = (p) => providers.push(p);
const activeProviders = () => providers.filter((p) => !p.module || modules.isEnabled(p.module));

/** Platzhalter der Module: [{ key, label, block }] */
async function dynamicPlaceholders() {
  const out = [];
  for (const p of activeProviders()) out.push(...(await p.list()));
  return out;
}

/** Werte der Platzhalter der Module für eine Buchung → { text: {}, html: {} } */
async function dynamicValues(b, lang) {
  const out = { text: {}, html: {} };
  for (const p of activeProviders()) {
    for (const [k, v] of Object.entries((await p.values(b, lang)) || {})) {
      if (v && typeof v === 'object') out.html[k] = v.html; else out.text[k] = v == null ? '' : String(v);
    }
  }
  return out;
}

/** Alle Platzhalter in einem Text: ['vorname', …] */
const usedPlaceholders = (s) => [...new Set([...String(s || '').matchAll(TOKEN_RE)].map((m) => m[1]))];


/* ---------- Daten einer Buchung ---------- */

/**
 * Alles, was Vorlagen und PDF über eine Buchung brauchen.
 * lang: Sprache der Texte (Titel, Orte, Nachweise); Standard: Sprache der Buchung
 * → { booking, participants, items, taxes, sessions, locations, proofs, url, lang }
 */
async function bookingData(bookingId, lang = null) {
  const b = await bookingRepo.findById(bookingId);
  if (!b) return null;
  lang = i18n.pick(lang || b.lang);
  const d = await bookingService.details(b);
  const [sessions, locations] = await Promise.all([repo.sessionsFor(b.occurrence_id), repo.locationNamesFor(b.occurrence_id, lang)]);
  // Titel der Tage in der Sprache der Mail
  for (const s of sessions) s.note = require('../../lib/note-tr').pick(s.note, s.note_tr, lang).text;
  let proofs = [];
  if (modules.isEnabled('requirements')) proofs = await require('../requirements/requirements.repository').proofsForBooking(b.id);
  if (lang !== i18n.MAIN) {
    const ev = (await require('../events/events.service').tr.forLang([b.event_id], lang))[b.event_id];
    if (ev && ev.title) b.event_title = ev.title;
    if (proofs.length) {
      const rq = await require('../requirements/requirements.service').tr.forLang([...new Set(proofs.map((p) => p.requirement_id))], lang);
      for (const p of proofs) if (rq[p.requirement_id] && rq[p.requirement_id].label) p.label = rq[p.requirement_id].label;
    }
  }
  // Anrede der buchenden Person in der Sprache der Mail
  let salutation = null;
  if (b.salutation && modules.isEnabled('salutations')) salutation = (await require('../salutations/salutations.service').byKey(lang)).get(b.salutation) || null;
  // Antworten auf die Buchungsfragen in der Sprache der Mail
  const answers = modules.isEnabled('booking-questions')
    ? await require('../booking-questions/questions.service').mailHtml(b.id, d.participants, lang, escapeHtml) : '';
  // Gültige Tickets mit QR-Code (Buchungsart „Tickets mit QR-Code“)
  const tickets = (await require('../bookings/booking-tickets').list(b, lang)).filter((t) => !t.revoked);
  // Platzhalter anderer Module (z. B. Inhaltsfelder)
  const dynamic = await dynamicValues(b, lang);
  return { ...d, sessions, locations, proofs, salutation, answers, tickets, dynamic, url: bookingService.pageUrl(b.access_token), lang };
}

const STATUS_TEXT = { ...bookingService.STATUSES, requested: 'Anfrage' };
/** Status als Text in einer Sprache (Deutsch wie in der Verwaltung) */
const statusText = (status, lang) => (lang === i18n.MAIN ? STATUS_TEXT[status] || status : i18n.t(lang, `booking.status.${status}`));
/** Dezimalzahl mit Komma, außer im Englischen */
const decimal = (n, lang) => (lang === 'en' ? String(n) : String(n).replace('.', ','));

// Werte, die der Auslöser mitbringt (nicht aus der Buchung): Text bzw. HTML-Blöcke
const EXTRA_TEXT = ['nachweis', 'person', 'grund', 'rechnungsnummer', 'rechnungsbetrag', 'faellig_am', 'teilnehmer_vorname', 'teilnehmer_nachname'];
const EXTRA_HTML = ['zahlungsinfo', 'aenderung', 'erstattung', 'ticket'];

/**
 * Werte der Platzhalter. extra: { nachweis, person, grund, rechnungsnummer, …, html: { zahlungsinfo } }
 * lang: Sprache der Texte und Formate (Standard: data.lang bzw. Deutsch)
 */
function values(data, settings, extra = {}, lang = data.lang || i18n.MAIN) {
  const b = data.booking;
  const T = (key, vars) => i18n.t(lang, key, vars);
  const money = (cents) => bookingService.money(cents, lang);
  const participantName = (id) => {
    const p = data.participants.find((x) => x.id === id);
    return p ? `${p.first_name} ${p.last_name}` : '';
  };
  const openProofs = data.proofs.filter((p) => ['open', 'rejected'].includes(p.status));
  const link = (url) => `<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`;
  return {
    text: {
      anrede: data.salutation ? data.salutation.label : '',
      briefanrede: (data.salutation && require('../salutations/salutations.service').greet(data.salutation, b.first_name, b.last_name))
        || T('msg.greeting', { first: b.first_name, last: b.last_name }),
      vorname: b.first_name, nachname: b.last_name, firma: b.company || '', email: b.email,
      buchungsnummer: b.number, status: statusText(b.status, lang),
      veranstaltung: b.event_title, termin: b.occurrence_id ? time.formatDateRange(b.first_date, b.last_date, lang) : T('booking.no_date'),
      ort: data.locations.join(', '), anzahl: String(b.quantity),
      // Abrechnung außerhalb: kein Betrag, sondern dieser Hinweis
      summe: !bookingService.amountsVisible(b) ? T('booking.payment_method.external') : b.total_cents == null ? T('summary.price_open') : money(b.total_cents),
      absender: settings.sender_name || '',
      ...Object.fromEntries(EXTRA_TEXT.map((k) => [k, extra[k] || ''])),
      ...((data.dynamic && data.dynamic.text) || {}),
    },
    html: {
      zeiten: data.sessions.length
        ? `<ul>${data.sessions.map((s) => `<li>${escapeHtml(time.formatDate(s.session_date, { weekday: true, lang }))}, ${escapeHtml(time.formatSessionTime(s, lang))}${s.note ? ' – ' + escapeHtml(s.note) : ''}</li>`).join('')}</ul>`
        : '',
      teilnehmende: data.participants.length
        ? `<p><b>${escapeHtml(T('form.participants'))}:</b></p><ul>${data.participants.map((p) => `<li>${escapeHtml(p.first_name)} ${escapeHtml(p.last_name)}</li>`).join('')}</ul>`
        : `<p><b>${escapeHtml(T('form.quantity'))}:</b> ${escapeHtml(String(b.quantity))}</p>`,
      positionen: itemsTable(data, lang),
      link: link(data.url),
      // Bestätigt, online zu bezahlen und noch offen (z. B. nach Freigabe oder Anfrage): Bitte mit Link zur Bezahlung
      zahlung: b.status === 'confirmed' && b.payment_method === 'online' && b.payment_status === 'open' && b.total_cents - (b.voucher_cents || 0) > 0
        ? `<p>${escapeHtml(T('msg.pay_online', { amount: money(b.total_cents - (b.voucher_cents || 0)) }))} ${link(data.url + '#bezahlen')}</p>` : '',
      link_verwaltung: link(`${config.publicUrl}/admin/bookings/${b.id}`),
      nachweise: openProofs.length
        ? `<ul>${openProofs.map((p) => `<li>${escapeHtml(p.label)} – ${escapeHtml(participantName(p.participant_id))}${p.due_date ? ', ' + escapeHtml(T('msg.until', { date: time.formatDate(p.due_date, { lang }) })) : ''}${p.status === 'rejected' ? ' (' + escapeHtml(T('requirements.proof_status.rejected')) + ')' : ''}</li>`).join('')}</ul>`
        : '',
      angaben: data.answers || '',
      tickets: data.tickets && data.tickets.length ? `<p>${escapeHtml(T('ticket.mail_note'))}</p>` : '',
      ...Object.fromEntries(EXTRA_HTML.map((k) => [k, (extra.html && extra.html[k]) || ''])),
      ...((data.dynamic && data.dynamic.html) || {}),
    },
    // Blöcke der Module (formatierte Texte)
    blocks: new Set(Object.keys((data.dynamic && data.dynamic.html) || {})),
  };
}

const TD = 'style="padding:4px 8px;border-bottom:1px solid #ddd;text-align:left"';
const TDR = 'style="padding:4px 8px;border-bottom:1px solid #ddd;text-align:right;white-space:nowrap"';

function itemsTable(data, lang = i18n.MAIN) {
  if (!data.items.length || !bookingService.amountsVisible(data.booking)) return '';
  const T = (key, vars) => i18n.t(lang, key, vars);
  const money = (cents) => bookingService.money(cents, lang);
  const rows = data.items.map((it) => {
    const qty = it.persons > 1 && it.unit !== 'flat' ? `${it.persons} × ` : '';
    return `<tr><td ${TD}>${escapeHtml(qty + it.label)}${it.location_name ? ' · ' + escapeHtml(it.location_name) : ''}</td><td ${TDR}>${it.total_cents == null ? escapeHtml(T('summary.open')) : escapeHtml(money(it.total_cents))}</td></tr>`;
  }).join('');
  const total = data.booking.total_cents == null ? T('summary.price_open') : money(data.booking.total_cents);
  const taxes = data.taxes.map((t) => `<tr><td ${TD}><small>${escapeHtml(T('summary.tax_included', { rate: decimal(t.rate, lang) }))}</small></td><td ${TDR}><small>${escapeHtml(money(t.tax))}</small></td></tr>`).join('');
  // Gutschein (Modul vouchers): damit bezahlt, noch zu zahlen, Restguthaben
  const b = data.booking;
  const v = data.voucher;
  let voucher = '';
  if (b.voucher_cents > 0 && b.total_cents != null) {
    voucher = `<tr><td ${TD}>${escapeHtml(T('summary.voucher', { code: b.voucher_code || '' }))}</td><td ${TDR}>${escapeHtml(money(-b.voucher_cents))}</td></tr>`
      + `<tr><td ${TD}><b>${escapeHtml(T(b.payment_status === 'paid' ? 'summary.rest' : 'summary.due'))}</b></td><td ${TDR}><b>${escapeHtml(money(b.total_cents - b.voucher_cents))}</b></td></tr>`;
  }
  const balance = v && v.kind === 'value' && b.voucher_cents > 0
    ? `<tr><td ${TD} colspan="2"><small>${escapeHtml(T('summary.voucher_balance', { code: v.code, amount: money(v.balance_cents) }))}${v.balance_cents > 0 && v.valid_until ? ' ' + escapeHtml(T('summary.voucher_valid_until', { date: time.formatDate(v.valid_until, { lang }) })) : ''}</small></td></tr>` : '';
  return `<table style="border-collapse:collapse;margin:8px 0;min-width:320px">${rows}<tr><td ${TD}><b>${escapeHtml(T('form.total'))}</b></td><td ${TDR}><b>${escapeHtml(total)}</b></td></tr>${voucher}${taxes}${balance}</table>`;
}

/* ---------- Füllen ---------- */

/** Platzhalter im HTML ersetzen (Werte maskiert, Blöcke als HTML) */
function fillHtml(html, v) {
  const isBlock = (k) => BLOCKS.has(k) || (v.blocks && v.blocks.has(k));
  // Ein Block allein in einem Absatz ersetzt den ganzen Absatz (keine Liste oder Tabelle in <p>)
  const alone = /<(p|div)>\s*\{\{\s*([a-z][a-z0-9_]*)\s*\}\}\s*(<br\s*\/?>)?\s*<\/\1>/g;
  return String(html).replace(alone, (m, tag, k) => (isBlock(k) ? (v.html[k] != null ? v.html[k] : '') : m)).replace(TOKEN_RE, (m, k) => {
    if (isBlock(k)) return v.html[k] != null ? v.html[k] : '';
    return v.text[k] != null ? escapeHtml(v.text[k]) : m;
  });
}

/** Platzhalter im Betreff (reiner Text) */
function fillText(s, v) {
  return String(s).replace(TOKEN_RE, (m, k) => (v.text[k] != null ? v.text[k] : '')).replace(/\s+/g, ' ').trim();
}

/** Einfacher Text aus HTML (zweiter Teil der Mail für Programme ohne HTML) */
function htmlToText(html) {
  return String(html)
    .replace(/<a\s[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gi, (m, href, label) => (label.replace(/<[^>]+>/g, '') === href ? href : `${label} (${href})`))
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<\/(p|div|li|tr|h\d|ul|ol|table)>/gi, '\n')
    .replace(/<\/td>/gi, '  ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Ganze Mail: Kopf mit Absender, Text, Fußzeile */
function wrapMail(bodyHtml, settings, lang = i18n.MAIN) {
  const head = settings.sender_name ? `<div style="font-size:18px;font-weight:bold;margin-bottom:16px">${escapeHtml(settings.sender_name)}</div>` : '';
  const foot = settings.footer ? `<div style="margin-top:24px;padding-top:12px;border-top:1px solid #ddd;color:#666;font-size:12px">${settings.footer}</div>` : '';
  return `<!DOCTYPE html><html lang="${escapeHtml(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>
<body style="margin:0;padding:0;background:#f4f4f4"><div style="max-width:640px;margin:0 auto;padding:24px;background:#fff;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">
${head}${bodyHtml}${foot}</div></body></html>`;
}

// Blöcke, die in bestimmten Vorlagen nicht fehlen dürfen (auch in eigenen Texten ohne den Platzhalter):
// Bitte um Online-Zahlung, Hinweis auf die Tickets. Leer bleiben sie ohnehin, wenn nichts zu sagen ist.
const AUTO_BLOCKS = [
  ['zahlung', ['booking_confirmed', 'request_confirmed']],
  ['tickets', ['booking_confirmed', 'request_confirmed', 'booking_changed']],
];

/** Fehlende Blöcke nach den Positionen (bzw. dem vorigen Block) einfügen, sonst vor dem Link bzw. am Ende */
function withAutoBlocks(html, key) {
  let prev = 'positionen';
  for (const [name, keys] of AUTO_BLOCKS) {
    const re = (k) => new RegExp(`<p>\\s*\\{\\{\\s*${k}\\s*\\}\\}\\s*<\\/p>`);
    if (!keys.includes(key)) continue;
    if (new RegExp(`\\{\\{\\s*${name}\\s*\\}\\}`).test(html)) { prev = name; continue; }
    const block = `<p>{{${name}}}</p>`;
    const after = html.match(re(prev)) || html.match(re('positionen'));
    if (after) html = html.replace(after[0], after[0] + block);
    else {
      const i = html.search(/<p>(?:(?!<\/p>)[\s\S])*\{\{\s*link\s*\}\}/);
      html = i >= 0 ? html.slice(0, i) + block + html.slice(i) : html + block;
    }
    prev = name;
  }
  return html;
}

/**
 * Vorlage für eine Buchung füllen. tpl: { subject, body, key }; lang: Sprache der Werte (Standard: data.lang)
 * → { subject, html (ganze Mail), text, body (nur der gefüllte Text) }
 */
function renderTemplate(tpl, data, settings, extra, lang = data.lang || i18n.MAIN) {
  return renderValues({ ...tpl, body: withAutoBlocks(tpl.body, tpl.key) }, values(data, settings, extra, lang), settings, lang);
}

/** Vorlage mit fertigen Werten füllen. v: { text, html, blocks } (values) */
function renderValues(tpl, v, settings, lang = i18n.MAIN) {
  const body = fillHtml(tpl.body, v);
  return { subject: fillText(tpl.subject, v), body, html: wrapMail(body, settings, lang), text: htmlToText(body + (settings.footer ? `<p>--</p>${settings.footer}` : '')) };
}

module.exports = { bookingData, renderTemplate, renderValues, usedPlaceholders, registerPlaceholders, dynamicPlaceholders, wrapMail, htmlToText, STATUS_TEXT, statusText, decimal };
