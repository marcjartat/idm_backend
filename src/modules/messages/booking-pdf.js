const time = require('../../lib/time');
const i18n = require('../../lib/i18n');
const { money: moneyText } = require('../../lib/money');
const { amountsVisible } = require('../orders/amounts');
const { MARGIN, GREY, startDoc, addressLines } = require('./pdf-layout');

// PDF zu einer Buchung (Bestätigung, Anfrage, Warteliste, Storno) im gemeinsamen Layout (pdf-layout.js),
// in der Sprache von data.lang (bookingData: Sprache der Buchung). Texte: pdf.* in src/i18n.

const TITLE_KEYS = { received: 'pdf.title.received', confirmed: 'pdf.title.confirmed', pending: 'pdf.title.pending', requested: 'pdf.title.requested', waitlisted: 'pdf.title.waitlisted', declined: 'pdf.title.declined', cancelled: 'pdf.title.cancelled' };
const titleOf = (b, lang) => i18n.t(lang, TITLE_KEYS[b.status] || 'pdf.title.pending');

/** data: bookingData() aus booking-data.js; settings: Einstellungen → Buffer */
async function bookingPdf(data, settings) {
  const b = data.booking;
  const lang = i18n.pick(data.lang || b.lang);
  const T = (key, vars) => i18n.t(lang, key, vars);
  const money = (c) => moneyText(c, lang);
  const date = (d) => new Date(d).toLocaleDateString(i18n.locale(lang), { day: '2-digit', month: '2-digit', year: 'numeric' });
  const decimal = (n) => (lang === 'en' ? String(n) : String(n).replace('.', ','));
  const title = `${titleOf(b, lang)} ${b.number}`;
  const p = await startDoc({ title, lang, sender: { name: settings.sender_name, address: settings.address, logo_file_id: settings.logo_file_id, footer: settings.footer } });
  const { doc, width } = p;

  p.header(
    addressLines({ company: b.company, name: `${b.first_name} ${b.last_name}`, street: b.street, postal_code: b.postal_code, city: b.city, country: b.country }, lang),
    [T('pdf.date', { date: date(new Date()) }), T('pdf.number', { n: b.number }), T(b.kind === 'request' ? 'pdf.requested_at' : 'pdf.booked_at', { date: date(b.created_at) })],
  );

  // Titel und Termin
  doc.font('Helvetica-Bold').fontSize(16).text(title, MARGIN, doc.y, { width });
  doc.moveDown(0.6);
  doc.fontSize(12).text(b.event_title, { width });
  doc.font('Helvetica').fontSize(10).text(b.occurrence_id ? time.formatDateRange(b.first_date, b.last_date, lang) : i18n.t(lang, 'booking.no_date'), { width });
  for (const s of data.sessions) doc.fillColor(GREY).text(`${time.formatDate(s.session_date, { weekday: true, lang })}, ${time.formatSessionTime(s, lang)}${s.note ? ' – ' + s.note : ''}`, { width });
  doc.fillColor('black');
  if (data.locations.length) doc.text(T('pdf.location', { list: data.locations.join(', ') }), { width });
  if (b.status === 'requested') doc.moveDown(0.5).fillColor(GREY).text(T('pdf.request_note'), { width }).fillColor('black');
  if (b.status === 'received') doc.moveDown(0.5).fillColor(GREY).text(T('pdf.received_note'), { width }).fillColor('black');
  if (b.status === 'waitlisted') doc.moveDown(0.5).fillColor(GREY).text(T('pdf.waitlist_note'), { width }).fillColor('black');

  // Teilnehmende
  doc.moveDown(1);
  if (data.participants.length) {
    doc.font('Helvetica-Bold').text(T('form.participants'));
    doc.font('Helvetica');
    data.participants.forEach((x, i) => doc.text(`${i + 1}. ${x.first_name} ${x.last_name}`, { width }));
  } else {
    doc.font('Helvetica-Bold').text(T('summary.quantity', { n: b.quantity })).font('Helvetica');
  }

  // Positionen
  // Abrechnung außerhalb: keine Beträge
  if (data.items.length && amountsVisible(b)) {
    doc.moveDown(1);
    const col = (t) => [{ text: t, w: 100 }];
    doc.fontSize(9);
    p.row(T('summary.item'), col(T('summary.amount')), { bold: true, grey: true });
    doc.fontSize(10);
    for (const it of data.items) {
      const qty = it.persons > 1 && it.unit !== 'flat' ? `${it.persons} × ` : '';
      const extra = [it.location_name, it.unit === 'day' ? T('summary.days', { n: it.quantity }) : it.unit === 'hour' ? T('summary.hours', { n: decimal(it.quantity) }) : null].filter(Boolean).join(', ');
      p.row(`${qty}${it.label}${extra ? ` (${extra})` : ''}`, col(it.total_cents == null ? T('summary.open') : money(it.total_cents)));
    }
    p.row(T('form.total'), col(b.total_cents == null ? T('summary.price_open') : money(b.total_cents)), { bold: true });
    if (b.voucher_cents > 0 && b.total_cents != null) {
      p.row(T('summary.voucher', { code: b.voucher_code || '' }), col(money(-b.voucher_cents)));
      p.row(T(b.payment_status === 'paid' ? 'summary.rest' : 'summary.due'), col(money(b.total_cents - b.voucher_cents)), { bold: true });
    }
    for (const t of data.taxes) p.row(T('summary.tax_included', { rate: decimal(t.rate) }), col(money(t.tax)), { grey: true, line: false });
    const v = data.voucher;
    if (v && v.kind === 'value' && b.voucher_cents > 0) p.row(T('summary.voucher_balance', { code: v.code, amount: money(v.balance_cents) }), [], { grey: true, line: false });
  }

  // Zahlung
  doc.moveDown(1).font('Helvetica').fontSize(10);
  // Ohne Hinweis, wenn außerhalb des Systems abgerechnet wird (Rechnung, Modul invoices aus)
  if (b.total_cents > 0 && !['declined', 'cancelled'].includes(b.status) && require('../bookings/bookings.service').paymentVisible(b)) {
    const paid = b.payment_status === 'paid';
    doc.text(T(paid ? 'pdf.paid' : b.payment_method === 'online' ? 'pdf.pay_online' : 'pdf.pay_invoice'), MARGIN, doc.y, { width });
  }
  doc.moveDown(0.5).fillColor(GREY).fontSize(9).text(T('pdf.online', { url: data.url }), MARGIN, doc.y, { width, link: data.url }).fillColor('black');

  return p.finish();
}

/** Dateiname, z. B. Buchungsbestätigung-B-2026-00012.pdf (Titel in der Sprache der Buchung) */
const pdfFilename = (b, lang = b.lang) => `${titleOf(b, i18n.pick(lang)).replace(/[^\p{L}]/gu, '')}-${b.number}.pdf`;

module.exports = { bookingPdf, pdfFilename };
