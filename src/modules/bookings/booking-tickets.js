const i18n = require('../../lib/i18n');
const time = require('../../lib/time');
const codes = require('../../lib/codes');
const events = require('../../lib/events');
const { withTransaction } = require('../../db/pool');
const repo = require('./bookings.repository');

// Tickets: Ist an der Buchungsart eine Aktion für Tickets gewählt (ticket_action, z. B. checkin), bekommt eine
// bestätigte Buchung je teilnehmender Person (bei „nur Anzahl“: je Platz) einen Code (lib/codes) mit dieser Aktion.
// sync() gleicht ab: fehlende Codes anlegen, Codes stornierter Personen bzw. nicht mehr bestätigter Buchungen sperren.
// Danach: Ereignis tickets.issued { bookingId, codeIds, mail } für neu angelegte Codes (Modul messages schickt
// mail: true die Tickets an die Personen).
//
// Ausgelöst über die Ereignisse der Buchungen; dieser Empfänger ist vor dem Modul messages angemeldet,
// damit die Bestätigung die Tickets schon kennt.

const REF = 'booking';
/** Status, in denen eine Buchung noch bestätigt werden kann (Tickets folgen) */
const PENDING = ['received', 'requested', 'waitlisted', 'pending'];

/** Hinweis unter den Tickets (Texte und Links: booking_tickets_note) als HTML; null = keiner */
function noteHtml(lang) {
  return require('./bookings.service').hintHtml('booking_tickets_note', lang, 'ticket.show_at_entry');
}
/** Derselbe Hinweis als reiner Text (PDF, Scan-Seite); null = keiner */
async function noteText(lang) {
  const h = await noteHtml(lang);
  if (!h) return null;
  const txt = h.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|li|h[1-6])>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{2,}/g, '\n').trim();
  return txt || null;
}
/** Gibt es zu dieser Buchung Tickets, sobald sie bestätigt ist? (Einstellung gesetzt, Status noch offen) */
async function pendingFor(b) {
  if (!PENDING.includes(b.status)) return false;
  const s = await settingFor(b);
  return !!(s && (s.mode === 'direct' || s.mode === 'request') && s.ticket_action && codes.action(s.ticket_action));
}

/** Wirksame Einstellung der Buchung (null ohne Termin) */
async function settingFor(b) {
  if (!b.occurrence_id) return null;
  return (await require('./bookings.settings').resolve([b.occurrence_id]))[b.occurrence_id] || null;
}

/**
 * Codes der Buchung abgleichen. reissue: [participantId] → neuen Code (andere Person eingetragen; before: bisheriger Name).
 * → { created: [Code], action, mail }
 */
async function sync(bookingId, { reissue = [], before = null } = {}) {
  const b = await repo.findById(bookingId);
  if (!b) return { created: [] };
  const s = await settingFor(b);
  const actionKey = s && (s.mode === 'direct' || s.mode === 'request') ? s.ticket_action : null;
  const active = b.status === 'confirmed' && !!actionKey && !!codes.action(actionKey);
  const created = [];
  await withTransaction(async (conn) => {
    await repo.lockBooking(conn, b.id);
    const existing = await codes.forRef(REF, b.id, { conn });
    if (b.status !== 'confirmed') {
      await codes.revoke(conn, existing.map((c) => c.id), b.status === 'cancelled' ? 'Buchung storniert' : 'Buchung nicht bestätigt');
      return;
    }
    if (!active) return; // keine Tickets (mehr) eingestellt: bestehende bleiben gültig
    const participants = await repo.participantsFor(b.id, { conn });
    const wanted = participants.length
      ? participants.map((p, i) => ({ targetType: 'participant', targetId: p.id, seq: i + 1 }))
      : Array.from({ length: b.quantity }, (_, i) => ({ targetType: 'seat', targetId: null, seq: i + 1 }));
    const key = (x) => (x.targetType === 'participant' ? `p:${x.targetId || x.target_id}` : `s:${x.seq}`);
    const want = new Set(wanted.map(key));
    const norm = (c) => ({ targetType: c.target_type, targetId: c.target_id, seq: c.seq });
    // Sperren: Person storniert bzw. Platz entfallen, oder andere Person eingetragen
    const drop = existing.filter((c) => !want.has(key(norm(c))) || (c.target_type === 'participant' && reissue.includes(c.target_id)));
    await codes.revoke(conn, drop.filter((c) => want.has(key(norm(c)))).map((c) => c.id), `Andere Person eingetragen${before ? ` (vorher ${before})` : ''}`);
    await codes.revoke(conn, drop.filter((c) => !want.has(key(norm(c)))).map((c) => c.id), c0Reason(participants.length));
    const have = new Set(existing.filter((c) => !drop.includes(c)).map((c) => key(norm(c))));
    for (const w of wanted) {
      if (have.has(key(w))) continue;
      created.push(await codes.create(conn, { action: actionKey, refType: REF, refId: b.id, ...w }));
    }
  });
  if (created.length) await events.emit('tickets.issued', { bookingId: b.id, codeIds: created.map((c) => c.id), mail: !!(s && s.ticket_mail) });
  return { created, action: actionKey, mail: !!(s && s.ticket_mail) };
}

const c0Reason = (withNames) => (withNames ? 'Person storniert' : 'Platz entfallen');

/**
 * Tickets einer Buchung für Seiten, PDF und API, in einer Sprache.
 * → [{ id, token, url, qr_svg, qr_png, participant_id, seq, name, label, revoked }]
 */
async function list(b, lang = i18n.MAIN, { revoked = false } = {}) {
  const all = await codes.forRef(REF, b.id, { revoked });
  if (!all.length) return [];
  const participants = await repo.participantsFor(b.id);
  const cancelled = revoked ? await repo.participantsFor(b.id, { cancelled: true }) : [];
  const byId = new Map([...participants, ...cancelled].map((p) => [p.id, p]));
  const seats = all.filter((c) => c.target_type === 'seat' && !c.revoked_at).length;
  return all.map((c) => {
    const p = c.target_type === 'participant' ? byId.get(c.target_id) : null;
    const name = p ? `${p.first_name} ${p.last_name}`.trim() : null;
    return {
      id: c.id, token: c.token, url: codes.url(c.token), qr_svg: `/c/${c.token}/qr.svg`, qr_png: `/c/${c.token}/qr.png`,
      participant_id: c.target_id || null, seq: c.seq, name, email: p ? p.email || null : null, is_booker: p ? !!p.is_booker : false,
      label: name || i18n.t(lang, 'ticket.seat', { n: c.seq, total: Math.max(seats, c.seq) }),
      action: c.action, revoked: !!c.revoked_at, sent_at: c.sent_at,
    };
  });
}

/* ---------- PDF ---------- */

/**
 * Tickets als PDF, ein Ticket je Seite. only: [codeId] (z. B. nur das Ticket einer Person) → { filename, content } oder null
 */
async function pdfFile(bookingId, { only = null } = {}) {
  const b = await repo.findById(bookingId);
  if (!b) return null;
  const lang = i18n.pick(b.lang);
  const T = (key, vars) => i18n.t(lang, key, vars);
  const note = await noteText(lang);
  let tickets = (await list(b, lang)).filter((t) => !t.revoked);
  if (only) tickets = tickets.filter((t) => only.includes(t.id));
  if (!tickets.length) return null;
  const mrepo = require('../messages/messages.repository');
  const occ = require('../messages/booking-messages.repository');
  const layout = await mrepo.settings();
  const [sessions, locations] = await Promise.all([occ.sessionsFor(b.occurrence_id), occ.locationNamesFor(b.occurrence_id, lang)]);
  let title = b.event_title;
  if (lang !== i18n.MAIN) {
    const ev = (await require('../events/events.service').tr.forLang([b.event_id], lang))[b.event_id];
    if (ev && ev.title) title = ev.title;
  }
  const { MARGIN, GREY, startDoc } = require('../messages/pdf-layout');
  const p = await startDoc({
    title: `${T('ticket.pdf_file')} ${b.number}`, lang,
    sender: { name: layout.sender_name || '', address: layout.address || null, logo_file_id: layout.logo_file_id || null, footer: layout.footer || null },
  });
  const { doc, width } = p;
  const center = { width, align: 'center' };
  for (const [i, t] of tickets.entries()) {
    if (i) doc.addPage();
    p.header([], [T('ticket.booking', { number: b.number })]);
    doc.font('Helvetica-Bold').fontSize(22).text(title, MARGIN, doc.y, center);
    doc.moveDown(0.3);
    doc.font('Helvetica').fontSize(13).text(time.formatDateRange(b.first_date, b.last_date, lang), center);
    const times = sessions.map((x) => `${time.formatDate(x.session_date, { weekday: true, lang })}, ${time.formatSessionTime(x, lang)}`);
    if (times.length > 1 || (times.length && sessions[0].time_mode === 'timed')) doc.fontSize(10).fillColor(GREY).text(times.join('\n'), center).fillColor('black');
    if (locations.length) doc.moveDown(0.2).fontSize(11).text(locations.join(', '), center);
    doc.moveDown(1.2);
    doc.font('Helvetica-Bold').fontSize(18).text(t.label, center);
    doc.moveDown(0.6);
    const size = 220;
    const png = await codes.qrPng(t.token, 600);
    doc.image(png, MARGIN + (width - size) / 2, doc.y, { width: size, height: size });
    doc.y += size + 10;
    doc.font('Helvetica').fontSize(8).fillColor(GREY).text(t.token, center);
    if (note) doc.moveDown(1).fontSize(11).fillColor('black').text(note, center);
  }
  const content = await p.finish();
  return { filename: `${T('ticket.pdf_file').replace(/[^\p{L}]/gu, '')}-${b.number}.pdf`, content, contentType: 'application/pdf' };
}

/* ---------- Ereignisse ---------- */

function register() {
  const run = (id, opts) => sync(id, opts).catch((err) => console.error('Tickets abgleichen:', err));
  events.on('booking.created', ({ id, status }) => (status === 'confirmed' ? run(id) : null));
  events.on('booking.confirmed', ({ id }) => run(id));
  events.on('booking.declined', ({ id }) => run(id));
  events.on('booking.expired', ({ id }) => run(id));
  events.on('booking.cancelled', ({ id }) => run(id));
  events.on('booking.changed', ({ id, change }) => run(id, {
    reissue: change && change.type === 'participant_updated' && change.nameChanged ? [change.participantId] : [],
    before: change && change.before,
  }));
}

module.exports = { sync, list, pdfFile, register, settingFor, noteHtml, noteText, pendingFor };
