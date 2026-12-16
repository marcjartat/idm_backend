// Codes mit hinterlegter Aktion. Ein Code (QR) zeigt auf /c/<token>; beim Scannen löst das Backend die
// Aktion des Codes aus. Der Code selbst weiß nichts von Check-in oder Einlass: Module melden Aktionen an.
//
//   codes.registerAction({
//     key: 'checkin', label: 'Check-in', module: 'checkin',   // Modul aus = Aktion nicht verfügbar
//     targets: ['booking_ticket'],      // wofür die Aktion wählbar ist (z. B. Tickets einer Buchung)
//     area: 'checkin',                  // Recht (lib/access, Stufe „bearbeiten“) zum Auslösen; null = öffentlich
//     auto: true,                       // ohne Rückfrage auslösen, wenn die Prüfung ohne Warnung durchgeht
//     button: 'Einchecken',             // Beschriftung des Knopfs
//     async describe(code, { lang })    → { title, subtitle, lines: [[Bezeichnung, Wert]], context }
//     async check(code, info, { user }) → { status: 'ok'|'warn'|'error', message, day }
//     async run(conn, code, info, { user, check }) → { result: 'ok'|'repeat', message, day }
//   })
//
// Ablauf beim Scannen: Code suchen → gesperrt/abgelaufen? → describe → check → (auto oder Knopf) run → Protokoll.
// Tabellen: access_codes (Code, Aktion, Bezug), access_code_scans (Protokoll; z. B. Anwesenheit = Scans „ok“).
const crypto = require('crypto');
const QRCode = require('qrcode');
const config = require('../config');
const db = require('../db/pool');
const modules = require('./modules');

const actions = new Map();

function registerAction(a) {
  if (!a || !a.key || !a.label || !a.describe || !a.run) throw new Error('Aktion braucht key, label, describe und run');
  if (actions.has(a.key)) throw new Error(`Aktion ${a.key} ist doppelt angemeldet`);
  actions.set(a.key, { targets: [], area: null, auto: false, button: 'Ausführen', ...a });
}

const enabled = (a) => !!a && (!a.module || modules.isEnabled(a.module));
/** Angemeldete und verfügbare Aktion oder null */
const action = (key) => (enabled(actions.get(key)) ? actions.get(key) : null);
/** Verfügbare Aktionen für ein Ziel (z. B. booking_ticket) → [{ key, label, … }] */
/** Angemeldete Aktion (auch wenn ihr Modul gerade aus ist) */
const known = (key) => actions.has(key);
const actionsFor = (target) => [...actions.values()].filter((a) => enabled(a) && a.targets.includes(target));

const newToken = () => crypto.randomBytes(16).toString('base64url');
const url = (token) => `${config.publicUrl}/c/${token}`;

const parse = (row) => (row ? { ...row, options: row.options ? JSON.parse(row.options) : {} } : null);

/** Code anlegen. c: { action, refType, refId, targetType, targetId, seq, options, validFrom, validUntil } → Code */
async function create(conn, c) {
  const row = {
    id: crypto.randomUUID(), token: newToken(), action: c.action, ref_type: c.refType, ref_id: c.refId,
    target_type: c.targetType || null, target_id: c.targetId || null, seq: c.seq == null ? null : c.seq,
    options: c.options && Object.keys(c.options).length ? JSON.stringify(c.options) : null,
    valid_from: c.validFrom || null, valid_until: c.validUntil || null,
  };
  const keys = Object.keys(row);
  await conn.query(`INSERT INTO access_codes (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, keys.map((k) => row[k]));
  return parse({ ...row, revoked_at: null, sent_at: null });
}

/** Codes sperren (z. B. Storno). ids: [id] */
async function revoke(conn, ids, reason) {
  if (!ids.length) return;
  await conn.query('UPDATE access_codes SET revoked_at = NOW(3), revoked_reason = ? WHERE id IN (?) AND revoked_at IS NULL', [String(reason || '').slice(0, 100) || null, ids]);
}

async function byToken(token) {
  if (!/^[A-Za-z0-9_-]{10,64}$/.test(String(token || ''))) return null;
  const [rows] = await db.query('SELECT * FROM access_codes WHERE token = ?', [token]);
  return parse(rows[0]);
}

async function byId(id, conn = db) {
  const [rows] = await conn.query('SELECT * FROM access_codes WHERE id = ?', [id]);
  return parse(rows[0]);
}

/** Codes zu einem Bezug (z. B. Buchung), älteste zuerst; revoked: auch gesperrte */
async function forRef(refType, refIds, { revoked = false, conn = db } = {}) {
  const ids = Array.isArray(refIds) ? refIds : [refIds];
  if (!ids.length) return [];
  const [rows] = await conn.query(
    `SELECT * FROM access_codes WHERE ref_type = ? AND ref_id IN (?) ${revoked ? '' : 'AND revoked_at IS NULL'} ORDER BY created_at, seq`, [refType, ids]);
  return rows.map(parse);
}

const markSent = (conn, id) => conn.query('UPDATE access_codes SET sent_at = NOW(3) WHERE id = ?', [id]);

/** Eintrag ins Protokoll → id */
async function log(conn, code, { result, day = null, manual = false, note = null, userId = null }) {
  const id = crypto.randomUUID();
  await conn.query('INSERT INTO access_code_scans (id, code_id, action, result, day, manual, note, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [id, code.id, code.action, result, day, manual ? 1 : 0, note ? String(note).slice(0, 255) : null, userId]);
  return id;
}

/** Protokoll zu Codes (neueste zuerst), mit Namen der Person; codeIds: [id] */
async function scans(codeIds, { results = null, conn = db } = {}) {
  if (!codeIds.length) return [];
  const [rows] = await conn.query(
    `SELECT s.*, DATE_FORMAT(s.day, '%Y-%m-%d') AS day, u.name AS user_name, uu.name AS undone_by_name
       FROM access_code_scans s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN users uu ON uu.id = s.undone_by_user_id
      WHERE s.code_id IN (?) ${results ? 'AND s.result IN (?)' : ''} ORDER BY s.created_at DESC`,
    results ? [codeIds, results] : [codeIds]);
  return rows.map((r) => ({ ...r, manual: !!r.manual }));
}

async function scanById(id) {
  const [rows] = await db.query("SELECT s.*, DATE_FORMAT(s.day, '%Y-%m-%d') AS day FROM access_code_scans s WHERE s.id = ?", [id]);
  return rows[0] || null;
}

/** Eintrag zurücknehmen (z. B. versehentlich eingecheckt) */
async function undo(conn, scanId, userId) {
  await conn.query('UPDATE access_code_scans SET undone_at = NOW(3), undone_by_user_id = ? WHERE id = ? AND undone_at IS NULL', [userId, scanId]);
}

/** Zustand eines Codes ohne Aktion: null = gültig, sonst 'revoked' | 'not_yet' | 'expired' */
function state(code, now = new Date()) {
  if (code.revoked_at) return 'revoked';
  if (code.valid_from && new Date(code.valid_from) > now) return 'not_yet';
  if (code.valid_until && new Date(code.valid_until) < now) return 'expired';
  return null;
}

/* ---------- QR ---------- */

const QR_OPTS = { errorCorrectionLevel: 'M', margin: 2 };
const qrSvg = (token) => QRCode.toString(url(token), { ...QR_OPTS, type: 'svg' });
/** PNG als Buffer; width in Pixeln */
const qrPng = (token, width = 300) => QRCode.toBuffer(url(token), { ...QR_OPTS, type: 'png', width });

module.exports = {
  registerAction, action, known, actionsFor, url, create, revoke, byToken, byId, forRef, markSent, log, scans, scanById, undo, state, qrSvg, qrPng,
};
