// Excel-Dateien (.xlsx) schreiben, ohne große Abhängigkeit: Eine .xlsx-Datei ist ein Zip-Archiv mit XML-Dateien
// (Office Open XML). Gepackt wird mit fflate. Nur das, was Berichte brauchen: mehrere Tabellenblätter, Titelzeilen,
// fette Kopfzeile mit Filter, fixierte Kopfzeile, Spaltenbreiten, Zahlen, Beträge, Prozent, Datum, Summenzeile.
//
// workbook([{ name, title: ['Zeile', …], columns: [{ label, type, width }], rows: [[…]], totals: […] | null }]) → Buffer
// type: text | int | number | money (Cent) | percent (0–1) | date ('YYYY-MM-DD') | datetime (Date oder ISO)
const { zipSync, strToU8 } = require('fflate');

const esc = (s) => String(s)
  // Steuerzeichen sind in XML nicht erlaubt
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '') // eslint-disable-line no-control-regex
  .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Spaltenbuchstaben: 0 → A, 26 → AA */
function colName(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

const EPOCH = Date.UTC(1899, 11, 30);
/** Datum bzw. Zeitpunkt → Excel-Seriennummer (Tage seit 30.12.1899); Zeitpunkte in der Zeitzone tz */
function serial(v, type, tz) {
  if (type === 'date') {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
    return m ? (Date.UTC(+m[1], +m[2] - 1, +m[3]) - EPOCH) / 86400000 : null;
  }
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  // Ortszeit in der Zeitzone der Instanz als „Wandzeit“
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - EPOCH) / 86400000;
}

// Stile (Reihenfolge = Index in cellXfs)
const STYLE = { text: 0, head: 1, int: 2, number: 3, money: 4, percent: 5, date: 6, datetime: 7, title: 8, bold: 9, boldInt: 10, boldNumber: 11, boldMoney: 12, wrap: 13 };
const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="4"><numFmt numFmtId="164" formatCode="#,##0.00\\ &quot;€&quot;"/><numFmt numFmtId="165" formatCode="dd.mm.yyyy"/><numFmt numFmtId="166" formatCode="dd.mm.yyyy\\ hh:mm"/><numFmt numFmtId="167" formatCode="#,##0.##"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF4"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FF9AA5B1"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="14">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="9" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="3" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>
<xf numFmtId="167" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>
<xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Standard" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

/** Eine Zelle als XML; leere Werte entfallen */
function cell(ref, v, type, { bold = false, tz } = {}) {
  if (v == null || v === '') return '';
  if (['int', 'number', 'money', 'percent'].includes(type) && typeof v === 'number' && Number.isFinite(v)) {
    const n = type === 'money' ? v / 100 : v;
    const s = bold ? { int: STYLE.boldInt, number: STYLE.boldNumber, money: STYLE.boldMoney, percent: STYLE.percent }[type] : STYLE[type];
    return `<c r="${ref}" s="${s}"><v>${n}</v></c>`;
  }
  if (type === 'date' || type === 'datetime') {
    const n = serial(v, type, tz);
    if (n != null) return `<c r="${ref}" s="${STYLE[type]}"><v>${n}</v></c>`;
  }
  const s = bold ? STYLE.bold : type === 'wrap' ? STYLE.wrap : STYLE.text;
  return `<c r="${ref}" t="inlineStr"${s ? ` s="${s}"` : ''}><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
}

/** Breite einer Spalte aus Kopf und Inhalt (Zeichen), begrenzt */
function autoWidth(col, rows, i) {
  if (col.width) return col.width;
  let w = String(col.label || '').length + 2;
  for (const r of rows.slice(0, 500)) {
    const v = r[i];
    if (v == null) continue;
    const len = col.type === 'date' ? 11 : col.type === 'datetime' ? 17 : col.type === 'money' ? 13 : String(v).length;
    if (len + 2 > w) w = len + 2;
  }
  return Math.min(Math.max(w, 6), 60);
}

function sheetXml(sh, tz) {
  const cols = sh.columns;
  const lines = [];
  let r = 0;
  for (const t of sh.title || []) {
    r += 1;
    // erste Zeile groß und fett (Name des Berichts), weitere z. B. Filter
    lines.push(`<row r="${r}"><c r="A${r}" t="inlineStr" s="${r === 1 ? STYLE.title : STYLE.text}"><is><t xml:space="preserve">${esc(t)}</t></is></c></row>`);
  }
  if (sh.title && sh.title.length) r += 1; // Leerzeile
  r += 1;
  const head = r;
  lines.push(`<row r="${r}">${cols.map((c, i) => `<c r="${colName(i)}${r}" t="inlineStr" s="${STYLE.head}"><is><t xml:space="preserve">${esc(c.label)}</t></is></c>`).join('')}</row>`);
  for (const row of sh.rows) {
    r += 1;
    lines.push(`<row r="${r}">${cols.map((c, i) => cell(`${colName(i)}${r}`, row[i], c.type, { tz })).join('')}</row>`);
  }
  const last = r;
  if (sh.totals) {
    r += 1;
    lines.push(`<row r="${r}">${cols.map((c, i) => cell(`${colName(i)}${r}`, sh.totals[i], c.type, { bold: true, tz })).join('')}</row>`);
  }
  const lastCol = colName(Math.max(cols.length - 1, 0));
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="${head}" topLeftCell="A${head + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
${cols.length ? `<cols>${cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${autoWidth(c, sh.rows, i)}" customWidth="1"/>`).join('')}</cols>` : ''}
<sheetData>${lines.join('')}</sheetData>
${cols.length && sh.rows.length ? `<autoFilter ref="A${head}:${lastCol}${last}"/>` : ''}
<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>
</worksheet>`;
}

/** Namen der Blätter: höchstens 31 Zeichen, ohne []:*?/\, eindeutig */
function sheetNames(sheets) {
  const used = new Set();
  return sheets.map((s, i) => {
    let base = String(s.name || `Blatt ${i + 1}`).replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31) || `Blatt ${i + 1}`;
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n += 1) name = `${base.slice(0, 31 - String(n).length - 1)} ${n}`;
    used.add(name.toLowerCase());
    return name;
  });
}

/** Arbeitsmappe → Buffer. tz: Zeitzone für Zeitpunkte */
function workbook(sheets, { tz = 'Europe/Vienna' } = {}) {
  const list = sheets.length ? sheets : [{ name: 'Leer', columns: [], rows: [] }];
  const names = sheetNames(list);
  const files = {
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${list.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${list.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': STYLES_XML,
  };
  list.forEach((s, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = sheetXml(s, tz); });
  const zip = zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])), { level: 6 });
  return Buffer.from(zip);
}

const CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

module.exports = { workbook, colName, CONTENT_TYPE };
