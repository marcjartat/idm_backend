const db = require('../../db/pool');

const DATE = (col) => `DATE_FORMAT(${col}, '%Y-%m-%d')`;
const COLS = `i.*, ${DATE('i.invoice_date')} AS invoice_date, ${DATE('i.service_from')} AS service_from,
  ${DATE('i.service_to')} AS service_to, ${DATE('i.due_date')} AS due_date`;

/* ---------- Rechnungen ---------- */

async function findById(id, conn = db) {
  const [rows] = await conn.query(
    `SELECT ${COLS}, c.number AS cancels_number, ${DATE('c.invoice_date')} AS cancels_date, s.number AS cancelled_by_number,
       b.access_token, b.payment_status
     FROM invoices i
     LEFT JOIN invoices c ON c.id = i.cancels_invoice_id
     LEFT JOIN invoices s ON s.id = i.cancelled_by_id
     JOIN bookings b ON b.id = i.booking_id
     WHERE i.id = ?`, [id]);
  return rows[0] || null;
}

async function forBooking(bookingId, conn = db) {
  const [rows] = await conn.query(
    `SELECT ${COLS}, c.number AS cancels_number, s.number AS cancelled_by_number
     FROM invoices i LEFT JOIN invoices c ON c.id = i.cancels_invoice_id LEFT JOIN invoices s ON s.id = i.cancelled_by_id
     WHERE i.booking_id = ? ORDER BY i.created_at, i.number`, [bookingId]);
  return rows;
}

/** Gültige (nicht stornierte) Rechnungen einer Buchung */
async function activeForBooking(bookingId, conn = db) {
  const [rows] = await conn.query(
    `SELECT ${COLS} FROM invoices i WHERE i.booking_id = ? AND i.kind = 'invoice' AND i.cancelled_by_id IS NULL ORDER BY i.created_at`, [bookingId]);
  return rows;
}

async function itemsFor(invoiceIds, conn = db) {
  if (!invoiceIds.length) return [];
  const [rows] = await conn.query('SELECT * FROM invoice_items WHERE invoice_id IN (?) ORDER BY invoice_id, position', [invoiceIds]);
  return rows.map((r) => ({ ...r, tax_rate: Number(r.tax_rate), quantity: Number(r.quantity) }));
}

const FIELDS = [
  'id', 'number', 'kind', 'purpose', 'booking_id', 'cancels_invoice_id', 'invoice_date', 'service_from', 'service_to', 'due_date',
  'currency', 'net_cents', 'tax_cents', 'gross_cents',
  'recipient_company', 'recipient_name', 'recipient_street', 'recipient_postal_code', 'recipient_city', 'recipient_country',
  'recipient_vat_id', 'recipient_email', 'seller_name', 'seller_address', 'seller_vat_id', 'bank_name', 'iban', 'bic', 'payment_note', 'voucher_code', 'voucher_cents',
  'booking_number', 'event_title', 'pdf_file_id', 'created_by_user_id',
];

async function insert(conn, inv, items) {
  await conn.query(`INSERT INTO invoices (${FIELDS.join(', ')}) VALUES (?)`, [FIELDS.map((f) => (inv[f] == null ? (f === 'voucher_cents' ? 0 : null) : inv[f]))]);
  if (items.length) {
    await conn.query(
      'INSERT INTO invoice_items (id, invoice_id, position, label, quantity, unit_gross_cents, gross_cents, tax_rate) VALUES ?',
      [items.map((it, i) => [it.id, inv.id, i + 1, it.label, it.quantity, it.unit_gross_cents, it.gross_cents, it.tax_rate])]);
  }
}

async function setPdf(conn, id, fileId) {
  await conn.query('UPDATE invoices SET pdf_file_id = ? WHERE id = ?', [fileId, id]);
}

async function markCancelled(conn, id, stornoId) {
  await conn.query('UPDATE invoices SET cancelled_by_id = ? WHERE id = ? AND cancelled_by_id IS NULL', [stornoId, id]);
}

async function markMailed(ids) {
  if (ids.length) await db.query('UPDATE invoices SET mailed_at = CURRENT_TIMESTAMP(3) WHERE id IN (?)', [ids]);
}

/** Noch nicht verschickte Rechnungen einer Buchung */
async function unmailed(bookingId) {
  const [rows] = await db.query(
    `SELECT ${COLS} FROM invoices i WHERE i.booking_id = ? AND i.mailed_at IS NULL ORDER BY i.created_at, i.number`, [bookingId]);
  return rows;
}

/** Buchungszeile sperren (gegen doppelte Rechnungen bei gleichzeitigen Aufrufen) */
async function lockBooking(conn, bookingId) {
  await conn.query('SELECT id FROM bookings WHERE id = ? FOR UPDATE', [bookingId]);
}

/**
 * Liste in der Verwaltung. filter: { from, to (Rechnungsdatum), q (Nummer, Name, Firma), limit }
 */
async function list({ from = null, to = null, q = null, limit = 500 } = {}) {
  const where = [];
  const args = [];
  if (from) { where.push('i.invoice_date >= ?'); args.push(from); }
  if (to) { where.push('i.invoice_date <= ?'); args.push(to); }
  if (q) {
    where.push('(i.number LIKE ? OR i.booking_number LIKE ? OR i.recipient_name LIKE ? OR i.recipient_company LIKE ?)');
    const like = `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    args.push(like, like, like, like);
  }
  const [rows] = await db.query(
    `SELECT ${COLS}, c.number AS cancels_number, s.number AS cancelled_by_number, b.payment_status
     FROM invoices i
     LEFT JOIN invoices c ON c.id = i.cancels_invoice_id LEFT JOIN invoices s ON s.id = i.cancelled_by_id
     JOIN bookings b ON b.id = i.booking_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY i.invoice_date DESC, i.number DESC LIMIT ?`, [...args, limit]);
  return rows;
}

/* ---------- Einstellungen ---------- */

async function settings() {
  const [[r]] = await db.query('SELECT * FROM invoice_settings WHERE id = 1');
  return r || { due_days: 14 };
}

const SETTING_FIELDS = ['vat_id', 'bank_name', 'iban', 'bic', 'due_days', 'note'];

async function saveSettings(v, userId) {
  await db.query(
    `INSERT INTO invoice_settings (id, ${SETTING_FIELDS.join(', ')}, updated_by_user_id) VALUES (1, ${SETTING_FIELDS.map(() => '?').join(', ')}, ?)
     ON DUPLICATE KEY UPDATE ${SETTING_FIELDS.map((k) => `${k} = VALUES(${k})`).join(', ')}, updated_by_user_id = VALUES(updated_by_user_id)`,
    [...SETTING_FIELDS.map((k) => v[k]), userId]);
}

module.exports = {
  findById, forBooking, activeForBooking, itemsFor, insert, setPdf, markCancelled, markMailed, unmailed, lockBooking, list,
  settings, saveSettings,
};
