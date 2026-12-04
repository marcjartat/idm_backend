const crypto = require('crypto');
const express = require('express');
const sizeOf = require('image-size');
const db = require('../../db/pool');
const storage = require('./storage');
const { text } = require('../../lib/input');
const { HttpError, ValidationError, asyncHandler } = require('../../lib/errors');

// Erkannter Bildtyp → MIME-Typ und Dateiendung. Der vom Browser gemeldete Typ wird nicht vertraut.
const IMAGE_TYPES = {
  jpg: ['image/jpeg', '.jpg'],
  png: ['image/png', '.png'],
  webp: ['image/webp', '.webp'],
  gif: ['image/gif', '.gif'],
};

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
  let info;
  try {
    info = sizeOf(upload.buffer);
  } catch (err) {
    throw new ValidationError({ upload: 'Die Datei ist kein lesbares Bild.' });
  }
  const type = IMAGE_TYPES[info.type];
  if (!type) throw new ValidationError({ upload: 'Erlaubt sind JPG, PNG, WebP und GIF.' });

  const id = crypto.randomUUID();
  const checksum = crypto.createHash('sha256').update(upload.buffer).digest('hex');
  const storageKey = await storage.save(upload.buffer, type[1]);
  try {
    await db.query(
      `INSERT INTO files (id, storage_key, original_name, mime_type, size_bytes, width, height, checksum,
                          title, copyright, alt_text, caption, created_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, storageKey, upload.originalname.slice(0, 255), type[0], upload.size, info.width || null,
        info.height || null, checksum, text(meta.title), text(meta.copyright), text(meta.alt_text),
        text(meta.caption), userId]
    );
  } catch (err) {
    await storage.remove(storageKey);
    throw err;
  }
  return id;
}

/** Ändert die Metadaten an der Datei. Sie gelten überall, wo die Datei verwendet wird. */
async function updateMeta(id, meta) {
  await db.query('UPDATE files SET title = ?, copyright = ?, alt_text = ?, caption = ? WHERE id = ?', [
    text(meta.title), text(meta.copyright), text(meta.alt_text), text(meta.caption), id,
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
// Hinweis Prototyp: Dateien sind ohne Anmeldung abrufbar. Sobald Nachweise hier liegen,
// braucht es eine Zugriffsprüfung (öffentlich nur Bilder veröffentlichter Veranstaltungen).
router.get('/files/:id', asyncHandler(async (req, res) => {
  const file = await findById(req.params.id);
  if (!file) throw new HttpError(404, 'Datei nicht gefunden');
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
  findById,
  createImage,
  updateMeta,
  deleteIfUnreferenced,
};
