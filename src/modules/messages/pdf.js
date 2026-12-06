const fs = require('fs/promises');
const PDFDocument = require('pdfkit');
const time = require('../../lib/time');
const countries = require('../../lib/countries');
const files = require('../files');
const storage = require('../files/storage');
const bookingService = require('../bookings/bookings.service');
const { toPlainText } = require('../../lib/richtext');

// PDF zu einer Buchung (Bestätigung, Anfrage, Warteliste, Storno) mit Logo, Absender und Fußzeile
// aus den Einstellungen. Schrift Helvetica (im PDF eingebaut, mit Umlauten und €).

const TITLES = {
  confirmed: 'Buchungsbestätigung', pending: 'Buchung', requested: 'Anfrage', waitlisted: 'Warteliste',
  declined: 'Absage', cancelled: 'Stornobestätigung',
};
const MARGIN = 56;
const GREY = '#666666';

const money = (c) => bookingService.money(c);

/** Logo als Buffer (nur PNG und JPG; andere Formate kann das PDF nicht einbetten) */
async function logoBuffer(fileId) {
  if (!fileId) return null;
  const f = await files.findById(fileId);
  if (!f || !['image/png', 'image/jpeg'].includes(f.mime_type)) return null;
  try {
    return await fs.readFile(storage.absolutePath(f.storage_key));
  } catch (err) {
    return null;
  }
}

/** data: render.bookingData(); settings: Einstellungen → Buffer */
async function bookingPdf(data, settings) {
  const b = data.booking;
  const logo = await logoBuffer(settings.logo_file_id);
  const footer = settings.footer ? toPlainText(settings.footer.replace(/<\/(p|div)>|<br\s*\/?>/gi, ' · ')).replace(/(\s*·\s*)+$/, '').replace(/^(\s*·\s*)+/, '') : '';

  const doc = new PDFDocument({
    size: 'A4', margins: { top: MARGIN, bottom: MARGIN + 30, left: MARGIN, right: MARGIN }, bufferPages: true,
    info: { Title: `${TITLES[b.status] || 'Buchung'} ${b.number}`, Author: settings.sender_name || '' },
  });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const width = doc.page.width - 2 * MARGIN;
  const right = doc.page.width - MARGIN;

  // Kopf: Logo rechts, Absender links
  const top = MARGIN;
  if (logo) {
    try { doc.image(logo, right - 150, top, { fit: [150, 60], align: 'right' }); } catch (err) { /* defektes Bild: ohne Logo */ }
  }
  doc.font('Helvetica-Bold').fontSize(13).text(settings.sender_name || '', MARGIN, top, { width: width - 170 });
  if (settings.address) doc.font('Helvetica').fontSize(9).fillColor(GREY).text(settings.address, { width: width - 170 }).fillColor('black');

  // Anschrift der buchenden Person und Datum
  doc.y = Math.max(doc.y, top + 70) + 20;
  const addrTop = doc.y;
  const country = b.country ? countries.nameOf(b.country) : '';
  const lines = [b.company, `${b.first_name} ${b.last_name}`, b.street, [b.postal_code, b.city].filter(Boolean).join(' '), b.street ? country : null].filter(Boolean);
  doc.font('Helvetica').fontSize(10).text(lines.join('\n'), MARGIN, addrTop, { width: width / 2 });
  const afterAddr = doc.y;
  doc.fontSize(9).fillColor(GREY)
    .text(`Datum: ${new Date().toLocaleDateString('de-AT', { day: '2-digit', month: '2-digit', year: 'numeric' })}`, MARGIN + width / 2, addrTop, { width: width / 2, align: 'right' })
    .text(`Nummer: ${b.number}`, { width: width / 2, align: 'right' })
    .text(`${b.kind === 'request' ? 'Angefragt' : 'Gebucht'} am: ${new Date(b.created_at).toLocaleDateString('de-AT', { day: '2-digit', month: '2-digit', year: 'numeric' })}`, { width: width / 2, align: 'right' })
    .fillColor('black');
  doc.y = Math.max(afterAddr, doc.y) + 30;

  // Titel und Termin
  doc.font('Helvetica-Bold').fontSize(16).text(`${TITLES[b.status] || 'Buchung'} ${b.number}`, MARGIN, doc.y, { width });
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
    data.participants.forEach((p, i) => doc.text(`${i + 1}. ${p.first_name} ${p.last_name}`, { width }));
  } else {
    doc.font('Helvetica-Bold').text(`Anzahl: ${b.quantity}`).font('Helvetica');
  }

  // Positionen
  if (data.items.length) {
    doc.moveDown(1);
    const colAmount = 100;
    const row = (label, amount, { bold = false, grey = false, line = true } = {}) => {
      if (doc.y > doc.page.height - MARGIN - 80) doc.addPage();
      const y = doc.y;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fillColor(grey ? GREY : 'black');
      doc.text(label, MARGIN, y, { width: width - colAmount - 10 });
      const h = doc.y - y;
      doc.text(amount, right - colAmount, y, { width: colAmount, align: 'right' });
      doc.y = y + Math.max(h, 12) + 4;
      if (line) doc.moveTo(MARGIN, doc.y - 2).lineTo(right, doc.y - 2).strokeColor('#dddddd').lineWidth(0.5).stroke();
      doc.fillColor('black');
    };
    doc.font('Helvetica-Bold').fontSize(9).fillColor(GREY);
    row('Position', 'Betrag', { bold: true, grey: true });
    doc.fontSize(10);
    for (const it of data.items) {
      const qty = it.persons > 1 && it.unit !== 'flat' ? `${it.persons} × ` : '';
      const extra = [it.location_name, it.unit === 'day' ? `${it.quantity} Tage` : it.unit === 'hour' ? `${String(it.quantity).replace('.', ',')} Std.` : null].filter(Boolean).join(', ');
      row(`${qty}${it.label}${extra ? ` (${extra})` : ''}`, it.total_cents == null ? 'offen' : money(it.total_cents));
    }
    row('Gesamt', b.total_cents == null ? 'Preis offen' : money(b.total_cents), { bold: true });
    for (const t of data.taxes) row(`enthaltene USt. ${String(t.rate).replace('.', ',')} %`, money(t.tax), { grey: true, line: false });
  }

  // Zahlung
  doc.moveDown(1).font('Helvetica').fontSize(10);
  if (b.total_cents > 0 && !['declined', 'cancelled'].includes(b.status)) {
    const paid = b.payment_status === 'paid';
    doc.text(paid ? 'Der Betrag ist bezahlt. Vielen Dank!' : 'Bezahlung auf Rechnung. Die Rechnung erhalten Sie gesondert.', MARGIN, doc.y, { width });
  }
  doc.moveDown(0.5).fillColor(GREY).fontSize(9).text(`Ihre Buchung online: ${data.url}`, MARGIN, doc.y, { width, link: data.url }).fillColor('black');

  // Fußzeile und Seitenzahl auf jeder Seite
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // sonst legt Text im unteren Rand eine neue Seite an
    const y = doc.page.height - MARGIN;
    doc.font('Helvetica').fontSize(8).fillColor(GREY);
    if (footer) doc.text(footer, MARGIN, y - 10, { width: width - 60, height: 30, ellipsis: true, lineBreak: true });
    if (range.count > 1) doc.text(`Seite ${i + 1} von ${range.count}`, right - 60, y - 10, { width: 60, align: 'right' });
  }
  doc.end();
  return done;
}

const pdfFilename = (b) => `${(TITLES[b.status] || 'Buchung').replace(/[^A-Za-zÄÖÜäöüß]/g, '')}-${b.number}.pdf`;

module.exports = { bookingPdf, pdfFilename };
