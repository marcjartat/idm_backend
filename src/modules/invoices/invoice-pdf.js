const time = require('../../lib/time');
const i18n = require('../../lib/i18n');
const bookingService = require('../bookings/bookings.service');
const { MARGIN, GREY, startDoc, addressLines } = require('../messages/pdf-layout');

// PDF einer Rechnung bzw. Storno-Rechnung im gemeinsamen Layout. Pflichtangaben nach § 11 UStG:
// Absender mit UID, Empfänger (UID ab 10.000 € brutto nötig, sonst wenn vorhanden), Datum, fortlaufende
// Nummer, Leistung und Leistungszeitraum, Entgelt netto, Steuersatz und Steuerbetrag.

// Sprache: inv.lang (Sprache der Buchung, nur beim Erzeugen bekannt); Texte inv.pdf.* in src/i18n
const decimal = (n, lang) => (lang === 'en' ? String(Number(n)) : String(Number(n)).replace('.', ','));
const rateText = (r, lang = 'de') => (lang === 'en' ? `${decimal(r, lang)}%` : `${decimal(r, lang)} %`);
const qtyText = (q, lang = 'de') => decimal(q, lang);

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
const TITLE_KEYS = { invoice: 'inv.invoice', cancellation: 'inv.cancellation' };
const titleOf = (inv, lang = inv.lang) => `${i18n.t(i18n.pick(lang), TITLE_KEYS[inv.kind])} ${inv.number}`;

/**
 * inv: Zeile aus invoices (mit cancels_number, cancels_date bei Storno), items: Positionen,
 * layout: { logo_file_id, footer } aus „Absender und Layout“, note: Zusatztext (Einstellungen) → Buffer
 */
async function invoicePdf(inv, items, { logo_file_id = null, footer = null, note = null } = {}) {
  const lang = i18n.pick(inv.lang);
  const T = (key, vars) => i18n.t(lang, key, vars);
  const money = (c) => bookingService.money(c, lang);
  const date = (d) => time.formatDate(d, { lang });
  const p = await startDoc({ title: titleOf(inv, lang), lang, sender: { name: inv.seller_name, address: inv.seller_address, logo_file_id, footer } });
  const { doc, width } = p;

  const recipient = addressLines({
    company: inv.recipient_company, name: inv.recipient_name, street: inv.recipient_street,
    postal_code: inv.recipient_postal_code, city: inv.recipient_city, country: inv.recipient_country,
  }, lang);
  if (inv.recipient_vat_id) recipient.push(T('inv.pdf.vat_id', { id: inv.recipient_vat_id }));
  p.header(recipient, [
    T('inv.pdf.date', { date: date(inv.invoice_date) }),
    T('inv.pdf.number', { n: inv.number }),
    T('inv.pdf.booking', { n: inv.booking_number }),
    inv.seller_vat_id ? T('inv.pdf.vat_id', { id: inv.seller_vat_id }) : null,
  ].filter(Boolean));

  doc.font('Helvetica-Bold').fontSize(16).text(titleOf(inv, lang), MARGIN, doc.y, { width });
  if (inv.kind === 'cancellation' && inv.cancels_number) {
    doc.font('Helvetica').fontSize(10).text(inv.cancels_date ? T('inv.pdf.cancels_dated', { n: inv.cancels_number, date: date(inv.cancels_date) }) : T('inv.pdf.cancels', { n: inv.cancels_number }), { width });
  }
  doc.moveDown(0.6);
  doc.font('Helvetica-Bold').fontSize(11).text(inv.event_title, { width });
  doc.font('Helvetica').fontSize(10);
  if (inv.service_from) doc.text(T('inv.pdf.period', { range: time.formatDateRange(inv.service_from, inv.service_to, lang) }), { width });

  // Positionen
  doc.moveDown(1);
  const cols = (qty, unit, rate, total) => [{ text: qty, w: 45 }, { text: unit, w: 80 }, { text: rate, w: 45 }, { text: total, w: 85 }];
  doc.fontSize(9);
  p.row(T('summary.item'), cols(T('inv.pdf.qty'), T('inv.pdf.unit_price'), T('inv.pdf.vat'), T('summary.amount')), { bold: true, grey: true });
  doc.fontSize(10);
  for (const it of items) {
    p.row(it.label, cols(qtyText(it.quantity, lang), it.unit_gross_cents == null ? '' : money(it.unit_gross_cents), rateText(it.tax_rate, lang), money(it.gross_cents)));
  }
  doc.moveDown(0.3);
  const sum = (label, amount, opts) => p.row(label, [{ text: amount, w: 255 }], opts);
  const taxes = taxesOf(items);
  sum(T('inv.pdf.net'), money(inv.net_cents), { line: false });
  for (const t of taxes) sum(T('inv.pdf.tax_line', { rate: rateText(t.rate, lang), net: money(t.net) }), money(t.tax), { line: false, grey: true });
  sum(T(inv.kind === 'cancellation' ? 'inv.pdf.credit_total' : 'inv.pdf.total'), money(inv.gross_cents), { bold: true });
  // Mit Wertgutschein bezahlt (wie eine Zahlung, ändert die Steuer nicht)
  const voucher = inv.kind === 'invoice' && inv.voucher_cents > 0 ? inv.voucher_cents : 0;
  const open = inv.gross_cents - voucher;
  if (voucher) {
    sum(T('inv.pdf.voucher', { code: inv.voucher_code || '' }), money(-voucher), { line: false });
    sum(T('inv.pdf.due_amount'), money(open), { bold: true });
  }
  doc.font('Helvetica').fontSize(9).fillColor(GREY).text(T('inv.pdf.currency_note', { currency: inv.currency === 'EUR' ? T('inv.pdf.euro') : inv.currency }), MARGIN, doc.y, { width }).fillColor('black');

  // Zahlung
  doc.moveDown(1).font('Helvetica').fontSize(10);
  if (inv.kind === 'invoice' && inv.payment_note) {
    doc.text(inv.payment_note, MARGIN, doc.y, { width });
  } else if (inv.kind === 'invoice' && open > 0) {
    const due = inv.due_date && inv.due_date !== inv.invoice_date ? T('inv.pdf.due_until', { date: date(inv.due_date) }) : T('inv.pdf.due_now');
    doc.text(T('inv.pdf.transfer', { amount: money(open), due }), MARGIN, doc.y, { width });
    if (inv.iban) {
      doc.moveDown(0.3);
      const bank = [T('inv.pdf.holder', { name: inv.seller_name }), inv.bank_name ? T('inv.pdf.bank', { name: inv.bank_name }) : null, `IBAN: ${inv.iban.replace(/(.{4})/g, '$1 ').trim()}`, inv.bic ? `BIC: ${inv.bic}` : null, T('inv.pdf.reference', { n: inv.number })];
      doc.text(bank.filter(Boolean).join('\n'), { width });
    } else {
      doc.text(T('inv.pdf.give_number', { n: inv.number }), { width });
    }
  } else if (inv.kind === 'cancellation') {
    doc.text(T('inv.pdf.cancelled_note', { n: inv.cancels_number || '' }).replace('  ', ' '), MARGIN, doc.y, { width });
  }
  if (note) doc.moveDown(0.8).fontSize(9).fillColor(GREY).text(note, MARGIN, doc.y, { width }).fillColor('black');

  return p.finish();
}

/** Dateiname, z. B. Rechnung-R-2026-00012.pdf; lang: Sprache der Buchung */
const pdfFilename = (inv, lang = inv.lang) => `${i18n.t(i18n.pick(lang), TITLE_KEYS[inv.kind]).replace(/[^\p{L}]/gu, '')}-${inv.number}.pdf`;

module.exports = { invoicePdf, pdfFilename, taxesOf, titleOf, TITLES };
