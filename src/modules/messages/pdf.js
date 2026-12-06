const time = require('../../lib/time');
const bookingService = require('../bookings/bookings.service');
const { MARGIN, GREY, startDoc, addressLines } = require('./pdf-layout');

// PDF zu einer Buchung (Bestätigung, Anfrage, Warteliste, Storno) im gemeinsamen Layout (pdf-layout.js).

const TITLES = {
  confirmed: 'Buchungsbestätigung', pending: 'Buchung', requested: 'Anfrage', waitlisted: 'Warteliste',
  declined: 'Absage', cancelled: 'Stornobestätigung',
};

const money = (c) => bookingService.money(c);
const deDate = (d) => new Date(d).toLocaleDateString('de-AT', { day: '2-digit', month: '2-digit', year: 'numeric' });

/** data: render.bookingData(); settings: Einstellungen → Buffer */
async function bookingPdf(data, settings) {
  const b = data.booking;
  const title = `${TITLES[b.status] || 'Buchung'} ${b.number}`;
  const p = await startDoc({ title, sender: { name: settings.sender_name, address: settings.address, logo_file_id: settings.logo_file_id, footer: settings.footer } });
  const { doc, width } = p;

  p.header(
    addressLines({ company: b.company, name: `${b.first_name} ${b.last_name}`, street: b.street, postal_code: b.postal_code, city: b.city, country: b.country }),
    [`Datum: ${deDate(new Date())}`, `Nummer: ${b.number}`, `${b.kind === 'request' ? 'Angefragt' : 'Gebucht'} am: ${deDate(b.created_at)}`],
  );

  // Titel und Termin
  doc.font('Helvetica-Bold').fontSize(16).text(title, MARGIN, doc.y, { width });
  doc.moveDown(0.6);
  doc.fontSize(12).text(b.event_title, { width });
  doc.font('Helvetica').fontSize(10).text(time.formatDateRange(b.first_date, b.last_date), { width });
  for (const s of data.sessions) doc.fillColor(GREY).text(`${time.formatDate(s.session_date, { weekday: true })}, ${time.formatSessionTime(s)}${s.note ? ' – ' + s.note : ''}`, { width });
  doc.fillColor('black');
  if (data.locations.length) doc.text(`Ort: ${data.locations.join(', ')}`, { width });
  if (b.status === 'requested') doc.moveDown(0.5).fillColor(GREY).text('Unverbindliche Anfrage: Der Platz ist erst mit unserer Bestätigung fix.', { width }).fillColor('black');
  if (b.status === 'waitlisted') doc.moveDown(0.5).fillColor(GREY).text('Sie stehen auf der Warteliste. Wir melden uns, sobald ein Platz frei wird.', { width }).fillColor('black');

  // Teilnehmende
  doc.moveDown(1);
  if (data.participants.length) {
    doc.font('Helvetica-Bold').text('Teilnehmende');
    doc.font('Helvetica');
    data.participants.forEach((x, i) => doc.text(`${i + 1}. ${x.first_name} ${x.last_name}`, { width }));
  } else {
    doc.font('Helvetica-Bold').text(`Anzahl: ${b.quantity}`).font('Helvetica');
  }

  // Positionen
  if (data.items.length) {
    doc.moveDown(1);
    const col = (t) => [{ text: t, w: 100 }];
    doc.fontSize(9);
    p.row('Position', col('Betrag'), { bold: true, grey: true });
    doc.fontSize(10);
    for (const it of data.items) {
      const qty = it.persons > 1 && it.unit !== 'flat' ? `${it.persons} × ` : '';
      const extra = [it.location_name, it.unit === 'day' ? `${it.quantity} Tage` : it.unit === 'hour' ? `${String(it.quantity).replace('.', ',')} Std.` : null].filter(Boolean).join(', ');
      p.row(`${qty}${it.label}${extra ? ` (${extra})` : ''}`, col(it.total_cents == null ? 'offen' : money(it.total_cents)));
    }
    p.row('Gesamt', col(b.total_cents == null ? 'Preis offen' : money(b.total_cents)), { bold: true });
    for (const t of data.taxes) p.row(`enthaltene USt. ${String(t.rate).replace('.', ',')} %`, col(money(t.tax)), { grey: true, line: false });
  }

  // Zahlung
  doc.moveDown(1).font('Helvetica').fontSize(10);
  if (b.total_cents > 0 && !['declined', 'cancelled'].includes(b.status)) {
    const paid = b.payment_status === 'paid';
    doc.text(paid ? 'Der Betrag ist bezahlt. Vielen Dank!' : b.payment_method === 'online' ? 'Bitte bezahlen Sie online über den Link zu Ihrer Buchung.' : 'Bezahlung auf Rechnung. Die Rechnung erhalten Sie gesondert.', MARGIN, doc.y, { width });
  }
  doc.moveDown(0.5).fillColor(GREY).fontSize(9).text(`Ihre Buchung online: ${data.url}`, MARGIN, doc.y, { width, link: data.url }).fillColor('black');

  return p.finish();
}

const pdfFilename = (b) => `${(TITLES[b.status] || 'Buchung').replace(/[^A-Za-zÄÖÜäöüß]/g, '')}-${b.number}.pdf`;

module.exports = { bookingPdf, pdfFilename };
