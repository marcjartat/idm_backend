const crypto = require('crypto');
const db = require('../db/pool');
const { withTransaction } = require('../db/pool');
const modules = require('./modules');

// Warteschlange für alles, was nach außen geht. Einträge werden gespeichert und im Hintergrund
// zugestellt (Aufgabe in jobs.js). Je Kanal gibt es einen Zusteller: channels.email = async (payload) => {}.
// Fehler werden mit wachsendem Abstand neu versucht; nach MAX_ATTEMPTS bleibt der Eintrag „failed“
// und lässt sich in der Verwaltung erneut anstoßen. Wirft ein Zusteller einen Fehler mit permanent: true
// (z. B. ungültige Adresse), wird nicht weiter versucht.

const STATUSES = { pending: 'wartet', sending: 'wird gesendet', sent: 'gesendet', failed: 'fehlgeschlagen' };
const RETRY_MINUTES = [1, 5, 30, 120, 360];
const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;
const BATCH = 10;
const STUCK_MINUTES = 10;

const channels = {};

function registerChannel(name, deliver) {
  channels[name] = deliver;
}

// Wozu ein Eintrag gehört (ref_type): Verweis auf die Seite in der Verwaltung. ref: { label, url(id), module (optional) }
const refs = {};
const registerRef = (type, ref) => { refs[type] = ref; };

/** Verweis eines Eintrags → { label, url } oder null (nichts angemeldet, Modul aus, Datensatz weg) */
async function refLink(entry) {
  const r = refs[entry.ref_type];
  if (!r || (r.module && !modules.isEnabled(r.module))) return null;
  const url = await r.url(entry.ref_id);
  return url ? { label: r.label, url } : null;
}

/**
 * Eintrag anlegen. entry: { channel, label, payload, refType, refId, userId }; conn optional (Transaktion).
 * → id
 */
async function enqueue(entry, conn = db) {
  const id = crypto.randomUUID();
  await conn.query(
    `INSERT INTO outbox (id, channel, label, payload, ref_type, ref_id, created_by_user_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, entry.channel, entry.label || null, JSON.stringify(entry.payload), entry.refType || null, entry.refId || null, entry.userId || null]);
  return id;
}

/** Fällige Einträge holen und als „sending“ markieren. SKIP LOCKED: mehrere Prozesse teilen sich die Arbeit. */
async function claim() {
  return withTransaction(async (conn) => {
    const [rows] = await conn.query(
      `SELECT * FROM outbox WHERE status = 'pending' AND next_attempt_at <= UTC_TIMESTAMP(3)
        ORDER BY next_attempt_at LIMIT ? FOR UPDATE SKIP LOCKED`, [BATCH]);
    if (rows.length) await conn.query(`UPDATE outbox SET status = 'sending', attempts = attempts + 1 WHERE id IN (?)`, [rows.map((r) => r.id)]);
    return rows.map((r) => ({ ...r, attempts: r.attempts + 1, payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload }));
  });
}

async function deliver(row) {
  const fn = channels[row.channel];
  try {
    if (!fn) throw Object.assign(new Error(`Kein Zusteller für Kanal ${row.channel}`), { permanent: true });
    await fn(row.payload, row);
    await db.query(`UPDATE outbox SET status = 'sent', sent_at = UTC_TIMESTAMP(3), last_error = NULL WHERE id = ?`, [row.id]);
  } catch (err) {
    const msg = String(err && err.message ? err.message : err).slice(0, 1000);
    const final = err.permanent || row.attempts >= MAX_ATTEMPTS;
    if (final) await db.query(`UPDATE outbox SET status = 'failed', last_error = ? WHERE id = ?`, [msg, row.id]);
    else {
      const wait = RETRY_MINUTES[Math.min(row.attempts - 1, RETRY_MINUTES.length - 1)];
      await db.query(
        `UPDATE outbox SET status = 'pending', last_error = ?, next_attempt_at = UTC_TIMESTAMP(3) + INTERVAL ? MINUTE WHERE id = ?`,
        [msg, wait, row.id]);
    }
  }
}

/** Ein Durchgang: hängengebliebene Einträge freigeben, Fällige zustellen. → Anzahl bearbeitet */
async function run() {
  await db.query(
    `UPDATE outbox SET status = 'pending' WHERE status = 'sending' AND updated_at < UTC_TIMESTAMP(3) - INTERVAL ? MINUTE`, [STUCK_MINUTES]);
  let n = 0;
  for (;;) {
    const rows = await claim();
    if (!rows.length) return n;
    for (const row of rows) await deliver(row);
    n += rows.length;
  }
}

/** Fehlgeschlagenen Eintrag neu anstoßen */
async function retry(id) {
  const [r] = await db.query(
    `UPDATE outbox SET status = 'pending', attempts = 0, next_attempt_at = UTC_TIMESTAMP(3) WHERE id = ? AND status = 'failed'`, [id]);
  return r.affectedRows > 0;
}

/** Kopie eines Eintrags erneut einreihen (z. B. Bestätigung nochmals senden) → neue id */
async function resend(id, userId) {
  const row = await findById(id);
  if (!row) return null;
  return enqueue({ channel: row.channel, label: row.label, payload: row.payload, refType: row.ref_type, refId: row.ref_id, userId });
}

const parse = (r) => ({ ...r, payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload });

async function findById(id) {
  const [rows] = await db.query('SELECT * FROM outbox WHERE id = ?', [id]);
  return rows[0] ? parse(rows[0]) : null;
}

/** Einträge, neueste zuerst. Filter: status, refType + refId, channel */
async function list({ status = null, refType = null, refId = null, channel = null, limit = 200 } = {}) {
  const where = [];
  const params = [];
  if (status) { where.push('status = ?'); params.push(status); }
  if (channel) { where.push('channel = ?'); params.push(channel); }
  if (refType) { where.push('ref_type = ? AND ref_id = ?'); params.push(refType, refId); }
  const [rows] = await db.query(
    `SELECT * FROM outbox ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ?`, [...params, limit]);
  return rows.map(parse);
}

async function countByStatus() {
  const [rows] = await db.query('SELECT status, COUNT(*) AS n FROM outbox GROUP BY status');
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
}

module.exports = { STATUSES, MAX_ATTEMPTS, registerChannel, registerRef, refLink, enqueue, run, retry, resend, findById, list, countByStatus };
