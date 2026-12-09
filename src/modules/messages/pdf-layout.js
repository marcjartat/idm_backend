const fs = require('fs/promises');
const i18n = require('../../lib/i18n');
const PDFDocument = require('pdfkit');
const countries = require('../../lib/countries');
const files = require('../files');
const storage = require('../files/storage');
const { toPlainText } = require('../../lib/richtext');

// Gemeinsames Layout aller PDFs (Buchungsbestätigung, Rechnung): Logo und Absender aus den
// Einstellungen „Absender und Layout“, Anschrift links, Angaben rechts, Tabelle, Fußzeile mit Seitenzahl.
// Schrift Helvetica (im PDF eingebaut, mit Umlauten und €).

const MARGIN = 56;
const GREY = '#666666';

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

/** Fußzeile (Rich Text) als eine Zeile Text */
const footerText = (html) => (html ? toPlainText(html.replace(/<\/(p|div)>|<br\s*\/?>/gi, ' · ')).replace(/(\s*·\s*)+$/, '').replace(/^(\s*·\s*)+/, '') : '');

/** Zeilen einer Anschrift: { company, name, street, postal_code, city, country }; lang: Sprache des Ländernamens */
function addressLines(a, lang = 'de') {
  const country = a.country ? countries.nameOf(a.country, lang) : '';
  return [a.company, a.name, a.street, [a.postal_code, a.city].filter(Boolean).join(' '), a.street ? country : null].filter(Boolean);
}

/**
 * Neues Dokument. sender: { name, address, logo_file_id, footer }; lang: Sprache (Seitenzahlen, PDF-Angabe)
 * → { doc, width, right, header(), row(), finish() }
 */
async function startDoc({ title, sender, lang = 'de' }) {
  const logo = await logoBuffer(sender.logo_file_id);
  const footer = footerText(sender.footer);
  const doc = new PDFDocument({
    size: 'A4', margins: { top: MARGIN, bottom: MARGIN + 30, left: MARGIN, right: MARGIN }, bufferPages: true,
    info: { Title: title, Author: sender.name || '' }, lang,
  });
  // Zeilenumbrüche aus Textfeldern kommen als \r\n; pdfkit zeichnet das \r sonst als Zeichen (z. B. „Ð“)
  const textRaw = doc.text.bind(doc);
  doc.text = (t, ...args) => textRaw(typeof t === 'string' ? t.replace(/\r\n?/g, '\n') : t, ...args);
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const width = doc.page.width - 2 * MARGIN;
  const right = doc.page.width - MARGIN;

  /** Kopf: Logo rechts, Absender links, darunter Anschrift (links) und Angaben (rechts) */
  function header(recipientLines, metaLines) {
    const top = MARGIN;
    if (logo) {
      try { doc.image(logo, right - 150, top, { fit: [150, 60], align: 'right' }); } catch (err) { /* defektes Bild: ohne Logo */ }
    }
    doc.font('Helvetica-Bold').fontSize(13).text(sender.name || '', MARGIN, top, { width: width - 170 });
    if (sender.address) doc.font('Helvetica').fontSize(9).fillColor(GREY).text(sender.address, { width: width - 170 }).fillColor('black');
    doc.y = Math.max(doc.y, top + 70) + 20;
    const addrTop = doc.y;
    doc.font('Helvetica').fontSize(10).text(recipientLines.join('\n'), MARGIN, addrTop, { width: width / 2 });
    const afterAddr = doc.y;
    doc.fontSize(9).fillColor(GREY);
    metaLines.forEach((l, i) => doc.text(l, MARGIN + width / 2, i ? undefined : addrTop, { width: width / 2, align: 'right' }));
    doc.fillColor('black');
    doc.y = Math.max(afterAddr, doc.y) + 30;
  }

  /** Tabellenzeile: Text links, Spalten rechts (je { text, w }) */
  function row(label, cols, { bold = false, grey = false, line = true } = {}) {
    if (doc.y > doc.page.height - MARGIN - 80) doc.addPage();
    const y = doc.y;
    const colsW = cols.reduce((s, c) => s + c.w, 0);
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fillColor(grey ? GREY : 'black');
    doc.text(label, MARGIN, y, { width: width - colsW - 10 });
    let h = doc.y - y;
    let x = right - colsW;
    for (const c of cols) {
      doc.text(c.text, x, y, { width: c.w, align: 'right' });
      h = Math.max(h, doc.y - y);
      x += c.w;
    }
    doc.y = y + Math.max(h, 12) + 4;
    if (line) doc.moveTo(MARGIN, doc.y - 2).lineTo(right, doc.y - 2).strokeColor('#dddddd').lineWidth(0.5).stroke();
    doc.fillColor('black');
  }

  /** Fußzeile und Seitenzahl auf jeder Seite, dann fertig → Buffer */
  function finish() {
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0; // sonst legt Text im unteren Rand eine neue Seite an
      const y = doc.page.height - MARGIN;
      doc.font('Helvetica').fontSize(8).fillColor(GREY);
      if (footer) doc.text(footer, MARGIN, y - 10, { width: width - 60, height: 30, ellipsis: true, lineBreak: true });
      if (range.count > 1) doc.text(i18n.t(lang, 'pdf.page', { n: i + 1, total: range.count }), right - 60, y - 10, { width: 60, align: 'right' });
    }
    doc.end();
    return done;
  }

  return { doc, width, right, header, row, finish };
}

module.exports = { MARGIN, GREY, startDoc, addressLines };
