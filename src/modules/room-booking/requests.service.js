// Raumanfragen: Jemand fragt einen freigegebenen Raum oder eine Kombination für einen Zeitraum an, das Team sagt zu oder ab.
// Erst die Zusage belegt den Raum (occupancy.service). Der Preis ist bis dahin ein unverbindlicher Richtpreis.
const crypto = require('crypto');
const config = require('../../config');
const db = require('../../db/pool');
const { withTransaction } = require('../../db/pool');
const events = require('../../lib/events');
const i18n = require('../../lib/i18n');
const mailer = require('../../lib/mailer');
const time = require('../../lib/time');
const locations = require('../locations/locations.service');
const dimensions = require('../locations/dimensions');
const rooms = require('./rooms.service');
const { parseMoney, moneyInput, estimate } = require('./price');
const { text, int } = require('../../lib/input');
const { HttpError, ValidationError } = require('../../lib/errors');

const STATUSES = { requested: 'Offen', confirmed: 'Zugesagt', declined: 'Abgesagt', cancelled: 'Storniert' };

/* ---------- Was angefragt werden kann ---------- */

/** Freigegebene Räume und aktive Kombinationen; all: auch die anderen (für bestehende Anfragen) */
async function targets(lang = i18n.MAIN, { all = false } = {}) {
  const [tree, [open], combos] = await Promise.all([locations.loadTree(lang), db.query('SELECT * FROM bookable_rooms'), rooms.combinations({ withReach: false })]);
  const names = await rooms.tr.forLang(combos.map((c) => c.id), lang);
  const priced = new Map(open.map((r) => [r.location_id, r]));
  const row = (n) => tree.byId.get(n.id) || n;
  const site = (n) => { const root = locations.rootOf(row(n)); return root.id === n.id ? null : root.name; };
  const prices = (x) => ({ price_day_cents: x ? x.price_day_cents : null, price_hour_cents: x ? x.price_hour_cents : null });
  const single = tree.flat.filter((n) => !n.is_online && (all || (n.is_active && priced.has(n.id) && priced.get(n.id).is_active))).map((n) => ({
    id: n.id, kind: 'room', name: n.name, site: site(n), capacity: n.capacity, dimensions: n.dimensions, ids: [n.id], rooms: [], ...prices(priced.get(n.id)),
    available: !!(n.is_active && priced.has(n.id) && priced.get(n.id).is_active),
  }));
  const groups = combos.filter((c) => all || (c.is_active && c.rooms.every((n) => n.is_active))).map((c) => ({
    id: c.id, kind: 'combination', name: (names[c.id] && names[c.id].name) || c.name, site: site(c.rooms[0]), capacity: c.capacity, dimensions: dimensions.sum(c.rooms.map((n) => row(n).dimensions)),
    ids: c.rooms.map((n) => n.id), rooms: c.rooms.map((n) => row(n).name), ...prices(c), available: !!c.is_active && c.rooms.every((n) => n.is_active),
  }));
  return [...single, ...groups];
}

async function targetOr404(id, lang) {
  const t = (await targets(lang)).find((x) => x.id === id);
  if (!t) throw new HttpError(404, 'Raum nicht gefunden');
  return t;
}

const money = (cents, lang = i18n.MAIN) => i18n.money(cents, config.currency, lang);

/** 'EUR 500 pro Tag · EUR 80 pro Stunde' oder 'Preis auf Anfrage' */
function priceText(t, lang) {
  const parts = [t.price_day_cents != null && i18n.t(lang, 'room.per_day', { price: money(t.price_day_cents, lang) }), t.price_hour_cents != null && i18n.t(lang, 'room.per_hour', { price: money(t.price_hour_cents, lang) })].filter(Boolean);
  return parts.join(' · ') || i18n.t(lang, 'form.on_request');
}

/* ---------- Eingaben ---------- */

const LIMITS = { first_name: 100, last_name: 100, company: 200, email: 255, phone: 50, message: 5000, staff_note: 5000 };

/** Zeitraum und Personen lesen → { v, errors }. admin: Vergangenes erlaubt */
function readSpan(body, { lang = i18n.MAIN, admin = false } = {}) {
  const T = (key, vars) => i18n.t(lang, key, vars);
  const errors = {};
  const v = {};
  v.first_date = time.parseDate(body.first_date);
  v.last_date = text(body.last_date) ? time.parseDate(body.last_date) : v.first_date;
  if (!v.first_date) errors.first_date = T('room.err.date');
  if (text(body.last_date) && !v.last_date) errors.last_date = T('room.err.date');
  for (const f of ['start_time', 'end_time']) {
    v[f] = text(body[f]) ? time.parseTime(body[f]) : null;
    if (text(body[f]) && !v[f]) errors[f] = T('room.err.time');
  }
  if (v.first_date && v.last_date) {
    if (!admin && v.first_date < time.todayIn(config.timezone)) errors.first_date = T('room.err.past');
    if (v.last_date < v.first_date) errors.last_date = T('room.err.order');
    else if (time.daysBetween(v.first_date, v.last_date) > 366) errors.last_date = T('room.err.too_long');
    else if (v.last_date === v.first_date && v.end_time && v.end_time <= (v.start_time || '00:00')) errors.end_time = T('room.err.order_time');
  }
  const n = int(body.persons, { min: 1, max: 1000000 });
  if (n.error) errors.persons = T('booking.err.quantity_int');
  v.persons = n.value;
  return { v, errors };
}

/** Formular lesen. admin: E-Mail und Datenschutz nicht nötig, Vergangenes erlaubt */
function read(body, { lang, admin = false, privacy = null }) {
  const T = (key, vars) => i18n.t(lang, key, vars);
  const { v, errors } = readSpan(body, { lang, admin });
  for (const f of ['first_name', 'last_name', 'company', 'email', 'phone', 'message', ...(admin ? ['staff_note'] : [])]) {
    v[f] = text(body[f]);
    if (v[f] && v[f].length > LIMITS[f]) errors[f] = T('booking.err.max_chars', { max: LIMITS[f] });
  }
  if (!v.first_name) errors.first_name = T('booking.err.first_name');
  if (!v.last_name) errors.last_name = T('booking.err.last_name');
  if (!v.email && !admin) errors.email = T('booking.err.email');
  else if (v.email && !mailer.isAddress(v.email)) errors.email = T('booking.err.email_invalid');

  if (privacy && body.privacy !== '1') errors.privacy = T('booking.err.privacy');
  return { v, errors };
}

const FIELDS = ['location_id', 'combination_id', 'first_date', 'start_time', 'last_date', 'end_time', 'persons', 'first_name', 'last_name', 'company', 'email', 'phone', 'message', 'price_cents'];

const refs = (t) => ({ location_id: t.kind === 'room' ? t.id : null, combination_id: t.kind === 'combination' ? t.id : null });

async function insert(v, { lang, source, user = null }) {
  const id = crypto.randomUUID();
  const token = crypto.randomBytes(32).toString('base64url');
  const number = await withTransaction(async (conn) => {
    const year = String(new Date().getFullYear());
    const n = await require('../bookings/bookings.repository').nextNumber(conn, 'room_request', year);
    const row = { id, access_token: token, number: `RA-${year}-${String(n).padStart(5, '0')}`, currency: config.currency, lang, source, updated_by_user_id: user ? user.id : null, ...v };
    await conn.query('INSERT INTO room_requests SET ?', [row]);
    return row.number;
  });
  await events.emit('room.requested', { id, source });
  return { id, token, number };
}

/** Datenschutz-Adresse wie bei den Buchungen */
const privacyUrl = async (lang) => (await require('../site-content/site-content.service').linkUrl('privacy', lang)) || config.booking.privacyUrl;

/** Öffentliche Anfrage → { id, token, number } */
async function create(targetId, body, { lang, source }) {
  lang = i18n.pick(lang);
  const t = await targetOr404(targetId, lang);
  if (text(body.bk_hp)) throw new ValidationError({ request: i18n.t(lang, 'booking.err.rejected') }); // Falle für Bots
  const privacy = await privacyUrl(lang);
  const { v, errors } = read(body, { lang, privacy });
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return insert({ ...v, ...refs(t), price_cents: estimate(t, v), privacy_accepted_at: privacy ? new Date() : null }, { lang, source });
}

/* ---------- Laden ---------- */

const COLS = `r.*, DATE_FORMAT(r.first_date, '%Y-%m-%d') AS first_date, DATE_FORMAT(r.last_date, '%Y-%m-%d') AS last_date,
  TIME_FORMAT(r.start_time, '%H:%i') AS start_time, TIME_FORMAT(r.end_time, '%H:%i') AS end_time, u.name AS updated_by_name`;

/** Zeitraum in Worten: 'Sa., 12.12.2026, 09:00–17:00' oder 'Fr., 11.12.2026, 18:00 – So., 13.12.2026' */
function spanText(r, lang = i18n.MAIN) {
  const day = (d) => time.formatDate(d, { weekday: true, lang });
  if (!r.start_time && !r.end_time) return `${time.formatDateRange(r.first_date, r.last_date, lang)}, ${i18n.t(lang, 'time.all_day')}`;
  if (r.first_date === r.last_date) return `${day(r.first_date)}, ${r.start_time || '00:00'}–${r.end_time || '24:00'}`;
  return `${day(r.first_date)}${r.start_time ? `, ${r.start_time}` : ''} – ${day(r.last_date)}${r.end_time ? `, ${r.end_time}` : ''}`;
}

/** Anfragen mit Raum. Filter: id, token, status (Liste), from/to (berührt den Zeitraum) */
async function find({ id = null, token = null, status = null, from = null, to = null, lang = i18n.MAIN } = {}) {
  const where = [];
  const params = [];
  if (id) { where.push('r.id = ?'); params.push(id); }
  if (token) { where.push('r.access_token = ?'); params.push(token); }
  if (status) { where.push('r.status IN (?)'); params.push(status); }
  if (from) { where.push('r.last_date >= ?'); params.push(from); }
  if (to) { where.push('r.first_date <= ?'); params.push(to); }
  const [rows] = await db.query(
    `SELECT ${COLS} FROM room_requests r LEFT JOIN users u ON u.id = r.updated_by_user_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.created_at DESC`, params);
  if (!rows.length) return [];
  const byId = new Map((await targets(lang, { all: true })).map((t) => [t.id, t]));
  return rows.map((r) => ({ ...r, target: byId.get(r.location_id || r.combination_id), when: spanText(r, lang) }));
}

async function getOr404(id) {
  const [r] = await find({ id });
  if (!r) throw new HttpError(404, 'Anfrage nicht gefunden');
  return r;
}

async function byToken(token, lang = null) {
  const hit = /^[A-Za-z0-9_-]{43}$/.test(token) ? (await find({ token }))[0] : null;
  if (!hit) throw new HttpError(404, 'Anfrage nicht gefunden');
  const use = i18n.pick(lang || hit.lang);
  return { ...(use === i18n.MAIN ? hit : (await find({ token, lang: use }))[0]), useLang: use };
}

async function counts() {
  const [rows] = await db.query('SELECT status, COUNT(*) AS n FROM room_requests GROUP BY status');
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
}

/** Andere offene Anfragen, die sich mit dieser überschneiden. open: offene Anfragen des Zeitraums, falls schon geladen */
async function rivals(r, { tree = null, open = null } = {}) {
  const { byId } = tree || await locations.loadTree();
  const family = (ids) => new Set(ids.flatMap((id) => { const n = byId.get(id); return n ? [id, ...locations.descendantIds(n)] : [id]; }));
  const mine = family(r.target.ids);
  const from = (x) => `${x.first_date} ${x.start_time || '00:00'}`;
  const until = (x) => `${x.last_date} ${x.end_time || '24:00'}`;
  return (open || await find({ status: ['requested'], from: r.first_date, to: r.last_date }))
    .filter((x) => x.id !== r.id && from(x) < until(r) && from(r) < until(x) && [...family(x.target.ids)].some((id) => mine.has(id)));
}

/* ---------- Verwaltung ---------- */

const toForm = (r) => ({
  target: r.location_id || r.combination_id, first_date: r.first_date, start_time: r.start_time || '', last_date: r.last_date, end_time: r.end_time || '',
  persons: r.persons == null ? '' : String(r.persons), first_name: r.first_name, last_name: r.last_name, company: r.company || '', email: r.email || '', phone: r.phone || '',
  message: r.message || '', staff_note: r.staff_note || '', price: moneyInput(r.price_cents),
});

/** Vom Team anlegen (id null) oder ändern. Preis leer = beim Anlegen Richtpreis, beim Ändern „auf Anfrage“ */
async function save(id, body, user) {
  const old = id ? await getOr404(id) : null;
  if (old && !['requested', 'confirmed'].includes(old.status)) throw new ValidationError({ request: 'Nur offene und zugesagte Anfragen lassen sich ändern.' });
  const { v, errors } = read(body, { lang: i18n.MAIN, admin: true });
  const t = (await targets(i18n.MAIN, { all: true })).find((x) => x.id === String(body.target || ''));
  if (!t || (!t.available && !(old && t.id === (old.location_id || old.combination_id)))) errors.target = 'Bitte einen Raum oder eine Kombination wählen.';
  const price = parseMoney(body.price);
  if (price === undefined) errors.price = 'Bitte einen Betrag wie 480,00 angeben.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const row = { ...v, ...refs(t), price_cents: price == null && !old ? estimate(t, v) : price };
  if (!old) return (await insert(row, { lang: i18n.MAIN, source: 'admin', user })).id;
  const cols = [...FIELDS, 'staff_note'];
  await db.query(`UPDATE room_requests SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_by_user_id = ? WHERE id = ?`, [...cols.map((c) => row[c]), user.id, id]);
  return id;
}

// Übergänge: Aktion → [von, nach]
const ACTIONS = { confirm: ['requested', 'confirmed'], decline: ['requested', 'declined'], cancel: ['confirmed', 'cancelled'] };

/** Zusagen, absagen, stornieren. body: { price (nur confirm), reply, notify } */
async function decide(id, action, body, user) {
  const [from, to] = ACTIONS[action];
  await getOr404(id);
  const reply = text(body.reply);
  const errors = {};
  if (reply && reply.length > 5000) errors.reply = 'Höchstens 5000 Zeichen.';
  const price = action === 'confirm' ? parseMoney(body.price) : null;
  if (price === undefined) errors.price = 'Bitte einen Betrag wie 480,00 angeben oder leer lassen.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const set = { status: to, reply, decided_at: new Date(), updated_by_user_id: user.id, ...(action === 'confirm' ? { price_cents: price } : {}) };
  const [r] = await db.query('UPDATE room_requests SET ? WHERE id = ? AND status = ?', [set, id, from]);
  if (!r.affectedRows) throw new ValidationError({ request: 'Der Status hat sich inzwischen geändert. Bitte die Anfrage neu ansehen.' });
  await events.emit('room.decided', { id, status: to, notify: body.notify === '1', userId: user.id });
}

/** Eben vom Team angelegte Anfrage gleich zusagen; der Preis bleibt der gespeicherte */
async function confirmNew(id, body, user) {
  const r = await getOr404(id);
  await decide(id, 'confirm', { price: moneyInput(r.price_cents), notify: body.notify }, user);
}

/* ---------- API ---------- */

/** Seite einer Anfrage: eigenes Frontend (ROOM_REQUEST_PAGE_URL) oder diese App */
const pageUrl = (token) => (config.roomRequestPageUrl ? config.roomRequestPageUrl.replace('{token}', encodeURIComponent(token)) : `${config.publicUrl}/raumanfrage/${token}`);

const targetToApi = (t, lang) => ({
  id: t.id, kind: t.kind, name: t.name, site: t.site, capacity: t.capacity, rooms: t.rooms, location_ids: t.ids,
  price: { currency: config.currency, day_cents: t.price_day_cents, hour_cents: t.price_hour_cents, text: priceText(t, lang) },
});

const priceLine = (r, lang) => (r.price_cents == null ? i18n.t(lang, 'room.on_request') : money(r.price_cents, lang));

const toApi = (r, lang) => ({
  number: r.number, lang: i18n.pick(r.lang), status: r.status, status_text: i18n.t(lang, `room.status.${r.status}`), room: { id: r.target.id, kind: r.target.kind, name: r.target.name },
  first_date: r.first_date, start_time: r.start_time, last_date: r.last_date, end_time: r.end_time, when_text: r.when, persons: r.persons,
  requester: { first_name: r.first_name, last_name: r.last_name, company: r.company, email: r.email, phone: r.phone }, message: r.message, reply: r.reply,
  price: { cents: r.price_cents, currency: r.currency, text: priceLine(r, lang), final: r.status === 'confirmed' }, note: i18n.t(lang, `room.note.${r.status}`), page_url: pageUrl(r.access_token),
});

module.exports = {
  STATUSES, targets, targetOr404, priceText, priceLine, privacyUrl, readSpan, create, confirmNew, estimate, find, getOr404, byToken, counts, rivals, toForm, save, decide, spanText, pageUrl, targetToApi, toApi, sizeText: dimensions.text, money, moneyInput,
};
