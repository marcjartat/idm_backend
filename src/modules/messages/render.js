const config = require('../../config');
const modules = require('../../lib/modules');
const time = require('../../lib/time');
const bookingRepo = require('../bookings/bookings.repository');
const bookingService = require('../bookings/bookings.service');
const repo = require('./messages.repository');
const { PLACEHOLDERS } = require('./templates');

// Platzhalter füllen und die E-Mail drumherum bauen.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);

const TOKEN_RE = /\{\{\s*([a-z_]+)\s*\}\}/g;
const BLOCKS = new Set(PLACEHOLDERS.filter((p) => p.block).map((p) => p.key));
const KNOWN = new Set(PLACEHOLDERS.map((p) => p.key));

/** Unbekannte Platzhalter in einem Text: ['xyz', …] */
const unknownPlaceholders = (s) => [...new Set([...String(s || '').matchAll(TOKEN_RE)].map((m) => m[1]).filter((k) => !KNOWN.has(k)))];

const money = (cents) => bookingService.money(cents);

/* ---------- Daten einer Buchung ---------- */

/**
 * Alles, was Vorlagen und PDF über eine Buchung brauchen.
 * → { booking, participants, items, taxes, sessions, locations, proofs, url }
 */
async function bookingData(bookingId) {
  const b = await bookingRepo.findById(bookingId);
  if (!b) return null;
  const d = await bookingService.details(b);
  const [sessions, locations] = await Promise.all([repo.sessionsFor(b.occurrence_id), repo.locationNamesFor(b.occurrence_id)]);
  let proofs = [];
  if (modules.isEnabled('requirements')) proofs = await require('../requirements/requirements.repository').proofsForBooking(b.id);
  return { ...d, sessions, locations, proofs, url: `${config.publicUrl}/buchung/${b.access_token}` };
}

const STATUS_TEXT = { ...bookingService.STATUSES, requested: 'Anfrage' };

// Werte, die der Auslöser mitbringt (nicht aus der Buchung): Text bzw. HTML-Blöcke
const EXTRA_TEXT = ['nachweis', 'person', 'grund', 'rechnungsnummer', 'rechnungsbetrag', 'faellig_am'];
const EXTRA_HTML = ['zahlungsinfo'];

/** Werte der Platzhalter. extra: { nachweis, person, grund, rechnungsnummer, …, html: { zahlungsinfo } } */
function values(data, settings, extra = {}) {
  const b = data.booking;
  const participantName = (id) => {
    const p = data.participants.find((x) => x.id === id);
    return p ? `${p.first_name} ${p.last_name}` : '';
  };
  const openProofs = data.proofs.filter((p) => ['open', 'rejected'].includes(p.status));
  const link = (url) => `<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`;
  return {
    text: {
      vorname: b.first_name, nachname: b.last_name, firma: b.company || '', email: b.email,
      buchungsnummer: b.number, status: STATUS_TEXT[b.status] || b.status,
      veranstaltung: b.event_title, termin: time.formatDateRange(b.first_date, b.last_date),
      ort: data.locations.join(', '), anzahl: String(b.quantity),
      summe: b.total_cents == null ? 'Preis offen' : money(b.total_cents),
      absender: settings.sender_name || '',
      ...Object.fromEntries(EXTRA_TEXT.map((k) => [k, extra[k] || ''])),
    },
    html: {
      zeiten: data.sessions.length
        ? `<ul>${data.sessions.map((s) => `<li>${escapeHtml(time.formatDate(s.session_date, { weekday: true }))}, ${escapeHtml(time.formatSessionTime(s))}${s.note ? ' – ' + escapeHtml(s.note) : ''}</li>`).join('')}</ul>`
        : '',
      teilnehmende: data.participants.length
        ? `<p><b>Teilnehmende:</b></p><ul>${data.participants.map((p) => `<li>${escapeHtml(p.first_name)} ${escapeHtml(p.last_name)}</li>`).join('')}</ul>`
        : `<p><b>Anzahl:</b> ${escapeHtml(String(b.quantity))}</p>`,
      positionen: itemsTable(data),
      link: link(data.url),
      link_verwaltung: link(`${config.publicUrl}/admin/bookings/${b.id}`),
      nachweise: openProofs.length
        ? `<ul>${openProofs.map((p) => `<li>${escapeHtml(p.label)} – ${escapeHtml(participantName(p.participant_id))}${p.due_date ? ', bis ' + escapeHtml(time.formatDate(p.due_date)) : ''}${p.status === 'rejected' ? ' (abgelehnt)' : ''}</li>`).join('')}</ul>`
        : '',
      ...Object.fromEntries(EXTRA_HTML.map((k) => [k, (extra.html && extra.html[k]) || ''])),
    },
  };
}

const TD = 'style="padding:4px 8px;border-bottom:1px solid #ddd;text-align:left"';
const TDR = 'style="padding:4px 8px;border-bottom:1px solid #ddd;text-align:right;white-space:nowrap"';

function itemsTable(data) {
  if (!data.items.length) return '';
  const rows = data.items.map((it) => {
    const qty = it.persons > 1 && it.unit !== 'flat' ? `${it.persons} × ` : '';
    return `<tr><td ${TD}>${escapeHtml(qty + it.label)}${it.location_name ? ' · ' + escapeHtml(it.location_name) : ''}</td><td ${TDR}>${it.total_cents == null ? 'offen' : escapeHtml(money(it.total_cents))}</td></tr>`;
  }).join('');
  const total = data.booking.total_cents == null ? 'Preis offen' : money(data.booking.total_cents);
  const taxes = data.taxes.map((t) => `<tr><td ${TD}><small>enthaltene USt. ${String(t.rate).replace('.', ',')} %</small></td><td ${TDR}><small>${escapeHtml(money(t.tax))}</small></td></tr>`).join('');
  return `<table style="border-collapse:collapse;margin:8px 0;min-width:320px">${rows}<tr><td ${TD}><b>Gesamt</b></td><td ${TDR}><b>${escapeHtml(total)}</b></td></tr>${taxes}</table>`;
}

/* ---------- Füllen ---------- */

/** Platzhalter im HTML ersetzen (Werte maskiert, Blöcke als HTML) */
function fillHtml(html, v) {
  // Ein Block allein in einem Absatz ersetzt den ganzen Absatz (keine Liste oder Tabelle in <p>)
  const alone = /<(p|div)>\s*\{\{\s*([a-z_]+)\s*\}\}\s*(<br\s*\/?>)?\s*<\/\1>/g;
  return String(html).replace(alone, (m, tag, k) => (BLOCKS.has(k) ? (v.html[k] != null ? v.html[k] : '') : m)).replace(TOKEN_RE, (m, k) => {
    if (BLOCKS.has(k)) return v.html[k] != null ? v.html[k] : '';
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
function wrapMail(bodyHtml, settings) {
  const head = settings.sender_name ? `<div style="font-size:18px;font-weight:bold;margin-bottom:16px">${escapeHtml(settings.sender_name)}</div>` : '';
  const foot = settings.footer ? `<div style="margin-top:24px;padding-top:12px;border-top:1px solid #ddd;color:#666;font-size:12px">${settings.footer}</div>` : '';
  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>
<body style="margin:0;padding:0;background:#f4f4f4"><div style="max-width:640px;margin:0 auto;padding:24px;background:#fff;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">
${head}${bodyHtml}${foot}</div></body></html>`;
}

/**
 * Vorlage für eine Buchung füllen. tpl: { subject, body }
 * → { subject, html (ganze Mail), text, body (nur der gefüllte Text) }
 */
function renderTemplate(tpl, data, settings, extra) {
  const v = values(data, settings, extra);
  const body = fillHtml(tpl.body, v);
  return { subject: fillText(tpl.subject, v), body, html: wrapMail(body, settings), text: htmlToText(body + (settings.footer ? `<p>--</p>${settings.footer}` : '')) };
}

module.exports = { bookingData, renderTemplate, unknownPlaceholders, wrapMail, htmlToText, STATUS_TEXT };
