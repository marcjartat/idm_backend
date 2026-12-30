const i18n = require('../../lib/i18n');
const modules = require('../../lib/modules');
const events = require('../../lib/events');
const jobs = require('../../lib/jobs');
const mailer = require('../../lib/mailer');
const outbox = require('../../lib/outbox');
const { money: moneyText } = require('../../lib/money');
const { HttpError } = require('../../lib/errors');
const bookings = require('../bookings/bookings.repository');
const messages = require('./messages.service');
const repo = require('./booking-messages.repository');
const render = require('./render');
const { escapeHtml } = render;
const pdf = require('./booking-pdf');
const { byKey } = require('./templates');
const { bookingData } = require('./booking-data');

// Nachrichten zu Buchungen: Auslöser, Empfänger, Anhänge und Erinnerungen. Der allgemeine Teil (Vorlagen, Versand)
// steht in messages.service und kommt ohne Buchungen aus.

/**
 * Nachricht zu einer Buchung nach Vorlage in die Warteschlange stellen. Nichts passiert, wenn das Modul aus ist,
 * die Vorlage abgeschaltet ist oder es keinen Empfänger gibt. → id des Eintrags oder null
 * opts: { extra: Werte für Platzhalter (siehe render.values), userId, force: auch abgeschaltete Vorlage,
 *         invoiceIds: Rechnungen als Anhang (Vorlagen mit pdf: 'invoice') }
 */
async function queueForBooking(key, bookingId, { extra = {}, userId = null, force = false, invoiceIds = [] } = {}) {
  const r = await messages.ready(key, { force });
  if (!r || r.def.recipient === 'participant') return null;
  const { def, tpl, settings } = r;
  // An die buchende Person in der Sprache der Buchung, ans Team deutsch
  const b0 = await bookings.findById(bookingId);
  if (!b0) return null;
  const lang = messages.translatable(def) ? i18n.pick(b0.lang) : i18n.MAIN;
  const data = await bookingData(bookingId, lang);
  if (!data) return null;
  const to = def.recipient === 'staff' ? settings.staff_email : data.booking.email;
  if (!to) return null;
  const m = render.renderTemplate({ ...(await messages.localized(tpl, lang)), key }, data, settings, extra, lang);
  let attachments = [];
  if (tpl.attach_pdf && def.recipient === 'booker') {
    if (def.pdf === 'invoice') attachments = messages.invoiceAttachments(invoiceIds);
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
  return messages.enqueue(key, m, { to, replyTo, attachments, settings, refType: 'booking', refId: bookingId, userId });
}

const TICKET_KEYS = ['booking_confirmed', 'request_confirmed', 'booking_changed'];

/**
 * Ticket an eine teilnehmende Person (Vorlage participant_ticket): QR-Code eingebettet, Ticket als PDF.
 * code: Code aus lib/codes (target participant). → id des Eintrags oder null
 */
async function queueForParticipant(bookingId, code, { userId = null } = {}) {
  const key = 'participant_ticket';
  const r = await messages.ready(key);
  if (!r) return null;
  const { tpl, settings } = r;
  const b0 = await bookings.findById(bookingId);
  if (!b0) return null;
  const lang = i18n.pick(b0.lang);
  const data = await bookingData(bookingId, lang);
  const p = data && data.participants.find((x) => x.id === code.target_id);
  if (!p || !p.email || !mailer.isAddress(p.email)) return null;
  const cid = `qr-${code.id}@ticket`;
  const ticket = `<p><img src="cid:${cid}" width="220" height="220" alt="QR-Code" style="display:block;width:220px;height:220px"></p>`
    + `<p style="color:#666;font-size:12px">${escapeHtml(i18n.t(lang, 'ticket.mail_code', { code: code.token }))}</p>`;
  const m = render.renderTemplate({ ...(await messages.localized(tpl, lang)), key }, data, settings,
    { teilnehmer_vorname: p.first_name, teilnehmer_nachname: p.last_name, html: { ticket } }, lang);
  const attachments = [{ type: 'code_qr', token: code.token, cid }];
  if (tpl.attach_pdf) attachments.push({ type: 'tickets_pdf', booking_id: bookingId, only: [code.id] });
  const [[c]] = await require('../../db/pool').query('SELECT e.reply_to_email, e.contact_email FROM events e WHERE e.id = ?', [b0.event_id]);
  return messages.enqueue(key, m, {
    to: p.email, replyTo: (c && (c.reply_to_email || c.contact_email)) || settings.reply_to || null, attachments, settings, refType: 'booking', refId: bookingId, userId,
  });
}

/** PDF einer Buchung → { filename, content } */
async function bookingPdf(bookingId) {
  const data = await bookingData(bookingId);
  if (!data) throw new HttpError(404, 'Buchung nicht gefunden');
  return { filename: pdf.pdfFilename(data.booking), content: await pdf.bookingPdf(data, await messages.getSettings()) };
}

/** Vorlagen, die sich in der Buchung von Hand senden lassen (ohne die, die einen Anlass brauchen) */
const manualKeys = (key) => {
  const def = byKey[key];
  return !!def && def.module === 'bookings' && def.recipient === 'booker' && !['proof_rejected', 'occurrence_cancelled'].includes(key);
};

/* ---------- Auslöser ---------- */

const CREATED = { confirmed: 'booking_confirmed', received: 'booking_received', requested: 'request_received', waitlisted: 'waitlisted' };

/**
 * Was geändert wurde, als HTML ({{aenderung}}). change: aus booking.changed bzw. { type: 'booking_cancelled' };
 * staff: Text fürs Team (deutsch, mit Hinweis auf Erstattung per Überweisung)
 */
function changeHtml(change, lang, { staff = false, bookingLang = lang } = {}) {
  const T = (key, vars) => escapeHtml(i18n.t(lang, key, vars));
  const money = (c) => moneyText(c, bookingLang);
  const lines = [];
  if (change.type === 'participant_updated') lines.push(change.nameChanged ? T('manage.change.replaced', { before: change.before, after: change.after }) : T('manage.change.updated', { name: change.after }));
  if (change.type === 'participant_cancelled') lines.push(T('manage.change.person_cancelled', { name: change.name }));
  if (change.type === 'booking_cancelled') lines.push(T(change.withdrawn ? 'manage.change.request_withdrawn' : 'manage.change.booking_cancelled'));
  if (change.refundOnline) lines.push(T(staff ? 'manage.change.refund_online_staff' : 'manage.change.refund_online', { amount: money(change.refundOnline) }));
  if (change.refundManual) lines.push(T(staff ? 'manage.change.refund_manual_staff' : 'manage.change.refund_manual', { amount: money(change.refundManual) }));
  return lines.map((l) => `<p>${l}</p>`).join('');
}

const handlers = {
  async 'booking.created'({ id, status, source, notify, userId, eventRequest, cart }) {
    // Wartet auf die Online-Zahlung: Mails erst, wenn bezahlt ist (booking.confirmed mit via: 'payment')
    if (status === 'pending') return;
    const key = eventRequest ? 'event_request_received' : CREATED[status];
    // Aus dem Warenkorb: eine gemeinsame Mail zu allem (orders/mails); ans Team geht nur, was es noch entscheiden muss, einzeln
    if (key && notify !== false && !cart) await queueForBooking(key, id, userId ? { userId } : undefined);
    // In der Verwaltung angelegt: das Team weiß es schon
    if (source !== 'admin' && !(cart && status === 'confirmed')) await queueForBooking('staff_new_booking', id);
  },
  async 'booking.confirmed'({ id, from, notify, userId, via, cart }) {
    if (cart) return;
    const paidNow = ['payment', 'invoice'].includes(via) && ['pending', 'expired'].includes(from);
    if (paidNow) await queueForBooking('staff_new_booking', id);
    if (notify === false) return;
    await queueForBooking(['requested', 'waitlisted'].includes(from) ? 'request_confirmed' : 'booking_confirmed', id, { userId });
  },
  async 'booking.expired'({ id, cart }) {
    if (cart) return;
    await queueForBooking('payment_expired', id);
  },
  async 'booking.declined'({ id, from, notify, userId }) {
    if (notify !== false) await queueForBooking(from === 'received' ? 'booking_declined' : 'request_declined', id, { userId });
  },
  async 'booking.cancelled'({ id, notify, userId, by, from, refundOnline, refundManual, occurrenceCancelled, refunded }) {
    if (notify !== false && occurrenceCancelled) {
      // Termin abgesagt: eigene Vorlage; Online-Erstattung nur nennen, wenn sie eingereiht ist
      const b = await bookings.findById(id);
      if (b) await queueForBooking('occurrence_cancelled', id, { userId, extra: { html: { erstattung: changeHtml({ refundOnline: refunded ? refundOnline : 0, refundManual }, i18n.pick(b.lang)) } } });
    } else if (notify !== false) await queueForBooking('booking_cancelled', id, { userId });
    // Selbst storniert bzw. Anfrage zurückgezogen: Hinweis ans Team
    if (by === 'booker') {
      await queueForBooking('staff_booking_changed', id, { extra: { html: { aenderung: changeHtml({ type: 'booking_cancelled', withdrawn: from !== 'confirmed', refundOnline, refundManual }, i18n.MAIN, { staff: true, bookingLang: i18n.MAIN }) } } });
    }
  },
  async 'booking.changed'({ id, change, by, notify, userId }) {
    const b = await bookings.findById(id);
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
    const b = await bookings.findById(bookingId);
    if (!b) return;
    const participants = await bookings.participantsFor(bookingId);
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
    const data = await bookingData(bookingId);
    const p = data && data.participants.find((x) => x.id === proof.participant_id);
    await queueForBooking('proof_rejected', bookingId, {
      userId, extra: { nachweis: proof.label, person: p ? `${p.first_name} ${p.last_name}` : '', grund: proof.review_note || '' },
    });
  },
};

/** Aufgabe: an fehlende Nachweise erinnern (einmal je Nachweis) */
async function remindProofs() {
  if (!modules.isEnabled('requirements')) return;
  const r = await messages.ready('proof_reminder');
  if (!r || r.settings.reminder_days == null) return;
  for (const g of await repo.proofsToRemind(r.settings.reminder_days)) {
    await queueForBooking('proof_reminder', g.booking_id);
    await repo.markReminded(g.ids);
  }
}

/** Beim Start anmelden. bookingsModule: das Buchungsmodul */
function register(bookingsModule) {
  for (const [name, fn] of Object.entries(handlers)) events.on(name, fn);
  jobs.register('proof-reminders', 60 * 60 * 1000, remindProofs);
  // Vorlagen zum Auftrag (Rechnung) mit allen Angaben der Buchung
  messages.registerOrderMail('booking', queueForBooking);
  messages.registerPreviewSource(async (lang) => {
    if (!modules.isEnabled('bookings')) return null;
    const latest = await repo.latestBookingId();
    const data = latest ? await bookingData(latest, lang) : null;
    return data && { data, source: `mit der letzten Buchung ${data.booking.number}` };
  });
  messages.registerAttachment('booking_pdf', async (a) => ({ ...(await bookingPdf(a.booking_id)), contentType: 'application/pdf' }));
  messages.registerAttachment('tickets_pdf', (a) => require('../bookings/booking-tickets').pdfFile(a.booking_id, { only: a.only || null }));

  bookingsModule.extendBooking({
    name: 'messages',
    isEnabled: messages.isEnabled,
    async adminData(booking) {
      return {
        bookingId: booking.id,
        // Nur Mails; Erstattungen laufen über dieselbe Warteschlange und stehen unter Zahlungen
        entries: await outbox.list({ refType: 'booking', refId: booking.id, channel: 'email', limit: 50 }),
        templates: (await messages.listTemplates()).filter((t) => manualKeys(t.key)),
        statuses: outbox.STATUSES,
      };
    },
    adminView: 'messages/_booking_admin',
    async publicData() { return {}; },
    publicView: 'messages/_booking_public',
  });
}

module.exports = { register, queueForBooking, bookingPdf, manualKeys };
