const i18n = require('../../lib/i18n');
const time = require('../../lib/time');
const { MARGIN, GREY, startDoc } = require('../messages/pdf-layout');

// Gutschein als PDF im gemeinsamen Layout (Logo, Absender, Fußzeile aus „Absender und Layout“).
// Sprache: v.lang. Texte vpdf.* in src/i18n.

const percentText = (p, lang) => (lang === 'en' ? String(Number(p)) : String(Number(p)).replace('.', ','));

/**
 * v: Gutschein; layout: Einstellungen von messages (sender_name, address, logo_file_id, footer);
 * settings: Einstellungen der Gutscheine (redeem_url, pdf_note) → Buffer
 */
async function voucherPdf(v, layout, settings) {
  const lang = i18n.pick(v.lang);
  const T = (key, vars) => i18n.t(lang, key, vars);
  const money = (c) => require('../bookings/bookings.service').money(c, lang);
  const title = `${T('vpdf.title')} ${v.code}`;
  const p = await startDoc({
    title, lang,
    sender: { name: layout.sender_name || '', address: layout.address || null, logo_file_id: layout.logo_file_id || null, footer: layout.footer || null },
  });
  const { doc, width } = p;
  p.header([], []);
  const center = { width, align: 'center' };

  doc.moveDown(1.5);
  doc.font('Helvetica-Bold').fontSize(30).text(T('vpdf.title'), MARGIN, doc.y, center);
  doc.moveDown(0.6);
  // Wert bzw. Rabatt
  const amount = v.kind === 'value' ? money(v.initial_cents)
    : v.discount_percent != null ? T('vpdf.discount_percent', { percent: percentText(v.discount_percent, lang) })
      : T('vpdf.discount_amount', { amount: money(v.discount_cents) });
  if (v.kind === 'value') doc.font('Helvetica').fontSize(13).text(T('vpdf.value'), center);
  doc.font('Helvetica-Bold').fontSize(26).text(amount, center);
  if (v.recipient_name) {
    doc.moveDown(0.8);
    doc.font('Helvetica').fontSize(14).text(T('vpdf.for', { name: v.recipient_name }), center);
  }
  if (v.dedication) {
    doc.moveDown(0.8);
    doc.font('Helvetica-Oblique').fontSize(12).text(v.dedication, MARGIN + 40, doc.y, { width: width - 80, align: 'center' });
  }

  // Code im Kasten
  doc.moveDown(1.5);
  const boxTop = doc.y;
  const boxW = 300;
  const boxX = MARGIN + (width - boxW) / 2;
  doc.font('Helvetica').fontSize(9).fillColor(GREY).text(T('vpdf.code'), boxX, boxTop + 12, { width: boxW, align: 'center' });
  doc.font('Helvetica-Bold').fontSize(24).fillColor('black').text(v.code, boxX, doc.y + 4, { width: boxW, align: 'center', characterSpacing: 2 });
  const boxH = doc.y - boxTop + 12;
  doc.roundedRect(boxX, boxTop, boxW, boxH, 6).strokeColor('#999999').lineWidth(1).stroke();
  doc.y = boxTop + boxH + 16;

  // Gültigkeit und Einlösen
  doc.font('Helvetica').fontSize(11).fillColor('black');
  const valid = [];
  if (v.valid_from) valid.push(T('vpdf.valid_from', { date: time.formatDate(v.valid_from, { lang }) }));
  valid.push(v.valid_until ? T('vpdf.valid_until', { date: time.formatDate(v.valid_until, { lang }) }) : T('vpdf.valid_unlimited'));
  doc.text(valid.join(' · '), MARGIN, doc.y, center);
  if (v.kind === 'value' && v.balance_cents !== v.initial_cents) {
    doc.moveDown(0.3).text(T('vpdf.balance', { amount: money(v.balance_cents), date: time.formatDate(time.todayIn(require('../../config').timezone), { lang }) }), center);
  }
  if (v.kind === 'discount' && v.min_total_cents) doc.moveDown(0.3).text(T('vpdf.min_total', { amount: money(v.min_total_cents) }), center);
  doc.moveDown(0.8);
  doc.text(T('vpdf.redeem'), center);
  if (settings.redeem_url) doc.fillColor('#1a56a8').text(settings.redeem_url, { ...center, link: settings.redeem_url, underline: true }).fillColor('black');
  if (settings.pdf_note) doc.moveDown(1.5).font('Helvetica').fontSize(9).fillColor(GREY).text(settings.pdf_note, MARGIN, doc.y, center).fillColor('black');
  return p.finish();
}

/** Dateiname, z. B. Gutschein-ABCD-2345.pdf */
const pdfFilename = (v) => `${i18n.t(i18n.pick(v.lang), 'vpdf.title').replace(/[^\p{L}]/gu, '')}-${v.code}.pdf`;

module.exports = { voucherPdf, pdfFilename };
