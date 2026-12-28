const config = require('../../config');
const i18n = require('../../lib/i18n');
const modules = require('../../lib/modules');
const bookingRepo = require('../bookings/bookings.repository');
const bookingService = require('../bookings/bookings.service');
const repo = require('./booking-messages.repository');
const { dynamicValues, escapeHtml } = require('./render');

// Daten einer Buchung für Vorlagen (render.values) und PDF (booking-pdf)

/**
 * Alles, was Vorlagen und PDF über eine Buchung brauchen.
 * lang: Sprache der Texte (Titel, Orte, Nachweise); Standard: Sprache der Buchung
 * → { booking, participants, items, taxes, sessions, locations, proofs, statusText, url, adminUrl, lang }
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
  return {
    ...d, sessions, locations, proofs, salutation, answers, tickets, dynamic, lang,
    statusText: statusText(b.status, lang), url: bookingService.pageUrl(b.access_token), adminUrl: `${config.publicUrl}/admin/bookings/${b.id}`,
  };
}

const STATUS_TEXT = { ...bookingService.STATUSES, requested: 'Anfrage' };
/** Status als Text in einer Sprache (Deutsch wie in der Verwaltung) */
const statusText = (status, lang) => (lang === i18n.MAIN ? STATUS_TEXT[status] || status : i18n.t(lang, `booking.status.${status}`));

module.exports = { bookingData };
