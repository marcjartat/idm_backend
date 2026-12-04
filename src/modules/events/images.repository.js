const db = require('../../db/pool');

const SELECT = `SELECT ei.*, f.original_name, f.mime_type, f.size_bytes, f.width, f.height, f.copyright,
    f.title AS file_title, f.alt_text AS file_alt_text, f.caption AS file_caption
  FROM event_images ei
  JOIN files f ON f.id = ei.file_id`;
const ORDER = `ORDER BY ei.role = 'cover' DESC, ei.sort_order, ei.created_at`;

async function listForEvent(eventId) {
  const [rows] = await db.query(`${SELECT} WHERE ei.event_id = ? ${ORDER}`, [eventId]);
  return rows;
}

async function listCovers(eventIds) {
  if (!eventIds.length) return [];
  const [rows] = await db.query(`${SELECT} WHERE ei.role = 'cover' AND ei.event_id IN (?)`, [eventIds]);
  return rows;
}

async function findForEvent(eventId, imageId) {
  const [rows] = await db.query(`${SELECT} WHERE ei.event_id = ? AND ei.id = ?`, [eventId, imageId]);
  return rows[0] || null;
}

async function eventUsesFile(eventId, fileId) {
  const [rows] = await db.query('SELECT 1 FROM event_images WHERE event_id = ? AND file_id = ? LIMIT 1', [eventId, fileId]);
  return rows.length > 0;
}

/** Titel veröffentlichter Veranstaltungen, die den Alternativtext der Datei erben (kein eigener Wert). */
async function publishedEventsInheritingAlt(fileId) {
  const [rows] = await db.query(
    `SELECT DISTINCT e.title FROM event_images ei JOIN events e ON e.id = ei.event_id
      WHERE ei.file_id = ? AND ei.alt_text IS NULL AND e.status = 'published' ORDER BY e.title`,
    [fileId]
  );
  return rows.map((r) => r.title);
}

async function nextSortOrder(conn, eventId) {
  const [rows] = await conn.query('SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM event_images WHERE event_id = ?', [eventId]);
  return Number(rows[0].n);
}

/** Macht ein bestehendes Titelbild zum Galeriebild, damit ein neues Titelbild gesetzt werden kann. */
async function demoteCover(conn, eventId, exceptImageId = '') {
  await conn.query(
    "UPDATE event_images SET role = 'gallery' WHERE event_id = ? AND role = 'cover' AND id <> ?",
    [eventId, exceptImageId]
  );
}

async function insert(conn, img) {
  await conn.query(
    `INSERT INTO event_images (id, event_id, file_id, role, sort_order, title, alt_text, caption)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [img.id, img.event_id, img.file_id, img.role, img.sort_order, img.title, img.alt_text, img.caption]
  );
}

async function update(conn, id, img) {
  await conn.query(
    'UPDATE event_images SET role = ?, sort_order = ?, title = ?, alt_text = ?, caption = ? WHERE id = ?',
    [img.role, img.sort_order, img.title, img.alt_text, img.caption, id]
  );
}

async function remove(id) {
  await db.query('DELETE FROM event_images WHERE id = ?', [id]);
}

module.exports = {
  listForEvent, listCovers, findForEvent, eventUsesFile, publishedEventsInheritingAlt, nextSortOrder, demoteCover, insert, update, remove,
};
