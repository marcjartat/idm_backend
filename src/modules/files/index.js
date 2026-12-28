const crypto = require('crypto');
const express = require('express');
const { imageSize: sizeOf } = require('image-size');
const db = require('../../db/pool');
const storage = require('./storage');
const { text, lengthErrors } = require('../../lib/input');
const { HttpError, ValidationError, asyncHandler } = require('../../lib/errors');

// Erkannter Bildtyp → MIME-Typ und Dateiendung. Der vom Browser gemeldete Typ wird nicht vertraut.
const IMAGE_TYPES = {
  jpg: ['image/jpeg', '.jpg'],
  png: ['image/png', '.png'],
  webp: ['image/webp', '.webp'],
  gif: ['image/gif', '.gif'],
};

/**
 * Erkennt den Bildtyp an den ersten Bytes. image-size wird nur für diese Typen aufgerufen,
 * weil seine Parser für andere Formate (ICNS, HEIF, JXL) in Version 1 hängen bleiben können.
 */
function detectImageType(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (/^GIF8[79]a$/.test(buf.toString('ascii', 0, 6))) return 'gif';
  return null;
}

// Dokumente (z. B. Nachweise): PDF und die üblichen Bildformate
const DOCUMENT_TYPES = { pdf: ['application/pdf', '.pdf'], jpg: IMAGE_TYPES.jpg, png: IMAGE_TYPES.png, webp: IMAGE_TYPES.webp };

/** Dokumenttyp an den ersten Bytes oder null */
function detectDocumentType(buf) {
  if (buf.length >= 5 && buf.toString('ascii', 0, 5) === '%PDF-') return 'pdf';
  const img = detectImageType(buf);
  return DOCUMENT_TYPES[img] ? img : null;
}

// Höchstlängen der Spalten in files (und gleichlautend in Verknüpfungen wie event_images)
const META_LIMITS = { title: 255, copyright: 255, alt_text: 500, caption: 500 };

/** Bereinigte Metadaten oder ValidationError mit Meldung unter 'meta'. */
function readMeta(meta, fields = Object.keys(META_LIMITS)) {
  const v = {};
  for (const f of fields) v[f] = text(meta[f]);
  const errors = lengthErrors(v, Object.fromEntries(fields.map((f) => [f, META_LIMITS[f]])));
  if (Object.keys(errors).length) {
    const labels = { title: 'Titel', copyright: 'Copyright', alt_text: 'Alternativtext', caption: 'Bildunterschrift' };
    const msg = Object.entries(errors).map(([f, e]) => `${labels[f]}: ${e}`).join(' ');
    throw new ValidationError({ meta: msg });
  }
  return v;
}

// Module melden hier, welche Tabellen auf files verweisen. So weiß das Dateimodul,
// wann eine Datei nicht mehr verwendet wird, ohne die anderen Module zu kennen.
const references = [];
function registerReference(table, column) {
  references.push({ table, column });
}

async function findById(id) {
  const [rows] = await db.query('SELECT * FROM files WHERE id = ?', [id]);
  return rows[0] || null;
}

/** Legt eine Bilddatei an. meta: { title, copyright, alt_text, caption } */
async function createImage(upload, userId, meta = {}) {
  const m = readMeta(meta);
  const detected = detectImageType(upload.buffer);
  if (!detected) throw new ValidationError({ upload: 'Erlaubt sind JPG, PNG, WebP und GIF.' });
  let info;
  try {
    info = sizeOf(upload.buffer);
  } catch (err) {
    throw new ValidationError({ upload: 'Die Datei ist kein lesbares Bild.' });
  }
  const type = IMAGE_TYPES[info.type];
  if (!type || info.type !== detected) throw new ValidationError({ upload: 'Die Datei ist kein lesbares Bild.' });

  const id = crypto.randomUUID();
  const checksum = crypto.createHash('sha256').update(upload.buffer).digest('hex');
  const storageKey = await storage.save(upload.buffer, type[1]);
  try {
    await db.query(
      `INSERT INTO files (id, storage_key, original_name, mime_type, size_bytes, width, height, checksum,
                          title, copyright, alt_text, caption, created_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, storageKey, upload.originalname.slice(0, 255), type[0], upload.size, info.width || null,
        info.height || null, checksum, m.title, m.copyright, m.alt_text, m.caption, userId]
    );
  } catch (err) {
    await storage.remove(storageKey);
    throw err;
  }
  return id;
}

/**
 * Legt ein privates Dokument an (PDF, JPG, PNG, WebP), z. B. einen Nachweis. Private Dateien sind nicht
 * über /files/:id abrufbar; das Modul, das sie verwendet, liefert sie mit eigener Prüfung aus (sendFile).
 * conn: optional die Transaktion des aufrufenden Moduls.
 */
async function createDocument(upload, userId, { conn = db } = {}) {
  const kind = detectDocumentType(upload.buffer);
  if (!kind) throw new ValidationError({ upload: 'Erlaubt sind PDF, JPG, PNG und WebP.' });
  const type = DOCUMENT_TYPES[kind];
  const id = crypto.randomUUID();
  const checksum = crypto.createHash('sha256').update(upload.buffer).digest('hex');
  const storageKey = await storage.save(upload.buffer, type[1]);
  try {
    await conn.query(
      `INSERT INTO files (id, storage_key, original_name, mime_type, size_bytes, checksum, is_private, created_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
      [id, storageKey, upload.originalname.slice(0, 255), type[0], upload.size, checksum, userId]);
  } catch (err) {
    await storage.remove(storageKey);
    throw err;
  }
  return id;
}

/**
 * Legt eine private Grafik an (z. B. Raumplan): SVG wird bereinigt (lib/svg), sonst JPG, PNG, WebP oder GIF.
 * → { id, viewBox: [x, y, breite, höhe] }
 */
async function createGraphic(upload, userId) {
  let buffer = upload.buffer;
  let type;
  let viewBox;
  const kind = detectImageType(buffer);
  if (kind) {
    let info = null;
    try { info = sizeOf(buffer); } catch (err) { /* unlesbar */ }
    if (!info || !info.width || !info.height || info.type !== kind) throw new ValidationError({ upload: 'Die Datei ist kein lesbares Bild.' });
    type = IMAGE_TYPES[kind];
    // Hochkant fotografiert (EXIF): Browser zeigen das Bild gedreht
    viewBox = info.orientation >= 5 ? [0, 0, info.height, info.width] : [0, 0, info.width, info.height];
  } else {
    if (!/<(\w+:)?svg[\s>]/i.test(buffer.toString('utf8'))) throw new ValidationError({ upload: 'Erlaubt sind SVG, PNG, JPG, WebP und GIF.' });
    const clean = require('../../lib/svg').cleanSvg(buffer);
    buffer = Buffer.from(clean.svg, 'utf8');
    viewBox = clean.viewBox;
    type = ['image/svg+xml', '.svg'];
  }
  const id = crypto.randomUUID();
  const storageKey = await storage.save(buffer, type[1]);
  try {
    await db.query(
      `INSERT INTO files (id, storage_key, original_name, mime_type, size_bytes, width, height, checksum, is_private, created_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [id, storageKey, upload.originalname.slice(0, 255), type[0], buffer.length, Math.round(viewBox[2]), Math.round(viewBox[3]),
        crypto.createHash('sha256').update(buffer).digest('hex'), userId]);
  } catch (err) {
    await storage.remove(storageKey);
    throw err;
  }
  return { id, viewBox };
}

/** Datei an die Antwort schicken (nach der Zugriffsprüfung des Moduls). maxAge (Sekunden): öffentlich zwischenspeichern, auch wenn die Datei als privat abgelegt ist. */
async function sendFile(res, id, { maxAge = null } = {}) {
  const file = await findById(id);
  if (!file) throw new HttpError(404, 'Datei nicht gefunden');
  res.type(file.mime_type);
  res.set('X-Content-Type-Options', 'nosniff');
  if (maxAge) res.set('Cache-Control', `public, max-age=${maxAge}`);
  else if (file.is_private) {
    res.set('Cache-Control', 'private, no-store');
    res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.original_name)}`);
  }
  res.sendFile(storage.absolutePath(file.storage_key));
}

/** Grafik aus createGraphic ausliefern. Die Richtlinie sperrt alles, was in einem SVG ausgeführt oder nachgeladen werden könnte. */
async function sendGraphic(res, id, options) {
  res.set('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'");
  await sendFile(res, id, options);
}

/** Ändert die Metadaten an der Datei. Sie gelten überall, wo die Datei verwendet wird. */
async function updateMeta(id, meta) {
  const m = readMeta(meta);
  await db.query('UPDATE files SET title = ?, copyright = ?, alt_text = ?, caption = ? WHERE id = ?', [
    m.title, m.copyright, m.alt_text, m.caption, id,
  ]);
}

async function countReferences(id) {
  let n = 0;
  for (const r of references) {
    const [rows] = await db.query(`SELECT COUNT(*) AS n FROM \`${r.table}\` WHERE \`${r.column}\` = ?`, [id]);
    n += Number(rows[0].n);
  }
  return n;
}

/** Löscht Datei und Eintrag, wenn kein Modul sie mehr verwendet. */
async function deleteIfUnreferenced(id) {
  const file = await findById(id);
  if (!file || (await countReferences(id)) > 0) return false;
  await db.query('DELETE FROM files WHERE id = ?', [id]);
  await storage.remove(file.storage_key);
  return true;
}

const router = express.Router();
// Hinweis Prototyp: Öffentliche Dateien (Bilder) sind ohne Anmeldung abrufbar. Private Dateien
// (Nachweise) nie über diesen Weg, sondern nur über die Seiten des Moduls, das sie verwendet.
router.get('/files/:id', asyncHandler(async (req, res) => {
  const file = await findById(req.params.id);
  if (!file || file.is_private) throw new HttpError(404, 'Datei nicht gefunden');
  res.type(file.mime_type);
  res.set('Cache-Control', 'public, max-age=86400');
  res.set('X-Content-Type-Options', 'nosniff');
  res.sendFile(storage.absolutePath(file.storage_key));
}));

module.exports = {
  name: 'files',
  label: 'Dateien',
  description: 'Gemeinsame Ablage für Bilder und Dokumente aller Module.',
  register(app) {
    app.use(router);
  },
  registerReference,
  readMeta,
  findById,
  createImage,
  createDocument,
  createGraphic,
  detectDocumentType,
  sendFile,
  sendGraphic,
  updateMeta,
  deleteIfUnreferenced,
};
