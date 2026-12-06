const time = require('../../lib/time');
const bookingService = require('../bookings/bookings.service');
const { MARGIN, GREY, startDoc, addressLines } = require('../messages/pdf-layout');

// PDF einer Rechnung bzw. Storno-Rechnung im gemeinsamen Layout. Pflichtangaben nach § 11 UStG:
// Absender mit UID, Empfänger (UID ab 10.000 € brutto nötig, sonst wenn vorhanden), Datum, fortlaufende
// Nummer, Leistung und Leistungszeitraum, Entgelt netto, Steuersatz und Steuerbetrag.

const money = (c) => bookingService.money(c);
const rateText = (r) => `${String(Number(r)).replace('.', ',')} %`;
const qtyText = (q) => String(Number(q)).replace('.', ',');

/** Kaufmännisch runden, für negative Beträge gleich wie für positive */
const roundSym = (x) => Math.sign(x) * Math.round(Math.abs(x));

/** USt. je Satz aus Bruttobeträgen: [{ rate, gross, net, tax }] */
function taxesOf(items) {
  const by = new Map();
  for (const it of items) by.set(Number(it.tax_rate), (by.get(Number(it.tax_rate)) || 0) + it.gross_cents);
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([rate, gross]) => {
    const net = roundSym(gross / (1 + rate / 100));
    return { rate, gross, net, tax: gross - net };
  });
}

const TITLES = { invoice: 'Rechnung', cancellation: 'Storno-Rechnung' };
const titleOf = (inv) => `${TITLES[inv.kind]} ${inv.number}`;

/**
 * inv: Zeile aus invoices (mit cancels_number, cancels_date bei Storno), items: Positionen,
 * layout: { logo_file_id, footer } aus „Absender und Layout“, note: Zusatztext (Einstellungen) → Buffer
 */
async function invoicePdf(inv, items, { logo_file_id = null, footer = null, note = null } = {}) {
  const p = await startDoc({ title: titleOf(inv), sender: { name: inv.seller_name, address: inv.seller_address, logo_file_id, footer } });
  const { doc, width } = p;

  const recipient = addressLines({
    company: inv.recipient_company, name: inv.recipient_name, street: inv.recipient_street,
    postal_code: inv.recipient_postal_code, city: inv.recipient_city, country: inv.recipient_country,
  });
  if (inv.recipient_vat_id) recipient.push(`UID: ${inv.recipient_vat_id}`);
  p.header(recipient, [
    `Rechnungsdatum: ${time.formatDate(inv.invoice_date)}`,
    `Rechnungsnummer: ${inv.number}`,
    `Buchung: ${inv.booking_number}`,
    inv.seller_vat_id ? `UID: ${inv.seller_vat_id}` : null,
  ].filter(Boolean));

  doc.font('Helvetica-Bold').fontSize(16).text(titleOf(inv), MARGIN, doc.y, { width });
  if (inv.kind === 'cancellation' && inv.cancels_number) {
    doc.font('Helvetica').fontSize(10).text(`zur Rechnung ${inv.cancels_number}${inv.cancels_date ? ` vom ${time.formatDate(inv.cancels_date)}` : ''}`, { width });
  }
  doc.moveDown(0.6);
  doc.font('Helvetica-Bold').fontSize(11).text(inv.event_title, { width });
  doc.font('Helvetica').fontSize(10);
  if (inv.service_from) doc.text(`Leistungszeitraum: ${time.formatDateRange(inv.service_from, inv.service_to)}`, { width });

  // Positionen
  doc.moveDown(1);
  const cols = (qty, unit, rate, total) => [{ text: qty, w: 45 }, { text: unit, w: 80 }, { text: rate, w: 45 }, { text: total, w: 85 }];
  doc.fontSize(9);
  p.row('Position', cols('Menge', 'Einzelpreis', 'USt.', 'Betrag'), { bold: true, grey: true });
  doc.fontSize(10);
  for (const it of items) {
    p.row(it.label, cols(qtyText(it.quantity), it.unit_gross_cents == null ? '' : money(it.unit_gross_cents), rateText(it.tax_rate), money(it.gross_cents)));
  }
  doc.moveDown(0.3);
  const sum = (label, amount, opts) => p.row(label, [{ text: amount, w: 255 }], opts);
  const taxes = taxesOf(items);
  sum('Summe netto', money(inv.net_cents), { line: false });
  for (const t of taxes) sum(`USt. ${rateText(t.rate)} von ${money(t.net)}`, money(t.tax), { line: false, grey: true });
  sum(inv.kind === 'cancellation' ? 'Gutschrift gesamt' : 'Gesamtbetrag', money(inv.gross_cents), { bold: true });
  doc.font('Helvetica').fontSize(9).fillColor(GREY).text('Alle Beträge in Euro; Einzelpreise und Beträge inklusive Umsatzsteuer.'.replace('Euro', inv.currency === 'EUR' ? 'Euro' : inv.currency), MARGIN, doc.y, { width }).fillColor('black');

  // Zahlung
  doc.moveDown(1).font('Helvetica').fontSize(10);
  if (inv.kind === 'invoice' && inv.payment_note) {
    doc.text(inv.payment_note, MARGIN, doc.y, { width });
  } else if (inv.kind === 'invoice' && inv.gross_cents > 0) {
    const due = inv.due_date && inv.due_date !== inv.invoice_date ? `bis ${time.formatDate(inv.due_date)}` : 'sofort nach Erhalt';
    doc.text(`Bitte überweisen Sie den Betrag von ${money(inv.gross_cents)} ${due} ohne Abzug.`, MARGIN, doc.y, { width });
    if (inv.iban) {
      doc.moveDown(0.3);
      const bank = [`Kontoinhaber: ${inv.seller_name}`, inv.bank_name ? `Bank: ${inv.bank_name}` : null, `IBAN: ${inv.iban.replace(/(.{4})/g, '$1 ').trim()}`, inv.bic ? `BIC: ${inv.bic}` : null, `Zahlungsreferenz: ${inv.number}`];
      doc.text(bank.filter(Boolean).join('\n'), { width });
    } else {
      doc.text(`Bitte geben Sie bei der Zahlung die Rechnungsnummer ${inv.number} an.`, { width });
    }
  } else if (inv.kind === 'cancellation') {
    doc.text(`Die Rechnung ${inv.cancels_number || ''} ist hiermit storniert. Bereits bezahlte Beträge erstatten bzw. verrechnen wir.`.replace('  ', ' '), MARGIN, doc.y, { width });
  }
  if (note) doc.moveDown(0.8).fontSize(9).fillColor(GREY).text(note, MARGIN, doc.y, { width }).fillColor('black');

  return p.finish();
}

const pdfFilename = (inv) => `${TITLES[inv.kind].replace('-', '')}-${inv.number}.pdf`;

module.exports = { invoicePdf, pdfFilename, taxesOf, titleOf, TITLES };
