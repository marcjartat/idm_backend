// Produkte einzeln verkaufen bzw. verleihen, ohne Termin oder Raum: eigene Positionsart „product“ (orders/kinds.js). Ware nach Menge,
// Leihgegenstände für einen Zeitraum. Der Auftrag führt Kunde, Zahlung und Storno selbst (orders/flow.js). Kein Versand: Übergabe vor Ort.
const crypto = require('crypto');
const config = require('../../config');
const db = require('../../db/pool');
const events = require('../../lib/events');
const i18n = require('../../lib/i18n');
const span = require('../../lib/span');
const time = require('../../lib/time');
const { text, int } = require('../../lib/input');
const { toPlainText } = require('../../lib/richtext');
const { HttpError, ValidationError } = require('../../lib/errors');
const addons = require('../orders/addons');
const orders = require('../orders/orders.repository');
const { usablePayment } = require('../orders/amounts');
const repo = require('./products.repository');
const provider = require('./provider');

const STATUSES = { requested: 'Angefragt', pending: 'Wartet auf Zahlung', confirmed: 'Bestellt', declined: 'Abgesagt', cancelled: 'Storniert', expired: 'Verfallen (nicht bezahlt)' };
const STATES = { requested: 'open', pending: 'waiting', expired: 'waiting', confirmed: 'fixed', declined: 'ended', cancelled: 'ended' };

/* ---------- Angebot ---------- */

const isLoan = (o) => o.kind === 'loan';

/** Alles, was es einzeln gibt, mit Preis und Bestand. v: Zeitraum (nur für Leihgegenstände) oder null */
async function offers(lang, v = null) {
  const tz = config.timezone;
  const base = { levels: [], all: true, lang };
  const [goods, loans] = await Promise.all([
    provider.form({ ...base, price: { firstDate: time.todayIn(tz), timezone: tz, days: 1, hours: null, locationIds: [] }, periods: null }),
    provider.form({ ...base, price: v ? { firstDate: v.first_date, timezone: tz, locationIds: [], ...span.lengthOf(v) } : null, periods: v ? [span.period(v, tz)] : null }),
  ]);
  if (!goods) return { data: null, list: [] };
  const list = goods.offers.map((o) => (isLoan(o) ? loans.offers.find((x) => x.id === o.id) || o : o)).filter((o) => o.single && o.kind !== 'service');
  return { data: { ...goods, admin: false }, list };
}

const maxOf = (o) => (o.counting === 'once' ? 1 : o.max);

const offerToApi = (o, lang) => ({
  id: o.id, kind: o.kind, name: o.name, text: o.text, text_plain: toPlainText(o.text) || null, image_url: o.image_id ? `${config.publicUrl}/files/${o.image_id}` : null, group: o.group,
  mode: o.on_request ? 'request' : 'direct', needs_period: isLoan(o),
  hints: isLoan(o) ? { last_date: i18n.t(lang, 'room.last_date_hint'), time: i18n.t(lang, 'room.time_hint') } : null, max: maxOf(o),
  available: o.left, available_text: o.left > 0 ? i18n.t(lang, 'addons.left', { n: o.left }) : null, sold_out: o.left === 0,
  note: [o.on_request ? i18n.t(lang, 'cart.state.request') : null, o.left === 0 ? i18n.t(lang, 'addons.sold_out') : null].filter(Boolean).join(', ') || null,
  price_text: o.price_text, free: o.free,
  prices: o.options.map((x) => ({ group: x.key, group_label: x.label, unit: x.unit, amount_cents: x.amount, units: x.units, total_cents: x.total, tax_rate: x.tax_rate, text: x.text })),
});

/* ---------- Gespeichert ---------- */

const COLS = `s.*, oi.order_id, oi.label, oi.total_cents, oi.ended_at, od.first_name, od.last_name, od.company, od.lang, od.number, od.pay_options, p.kind AS product_kind,
  DATE_FORMAT(s.first_date, '%Y-%m-%d') AS first_date, DATE_FORMAT(s.last_date, '%Y-%m-%d') AS last_date, TIME_FORMAT(s.start_time, '%H:%i') AS start_time, TIME_FORMAT(s.end_time, '%H:%i') AS end_time`;
async function find(ids, conn = db) {
  const list = [].concat(ids);
  if (!list.length) return [];
  const [rows] = await conn.query(`SELECT ${COLS} FROM product_sales s ${orders.join('s')} LEFT JOIN products p ON p.id = s.product_id WHERE s.id IN (?)`, [list]);
  return rows.map((r) => ({ ...r, units: Number(r.units), tax_rate: r.tax_rate == null ? null : Number(r.tax_rate), total_cents: r.total_cents == null ? null : Number(r.total_cents) }));
}
const one = async (id, conn) => (await find(id, conn))[0] || null;
const update = (conn, id, v) => conn.query('UPDATE product_sales SET ? WHERE id = ?', [v, id]);

const whenOf = (r, lang) => (r.first_date ? span.text(r, lang) : null);
const titleOf = (r) => addons.quantityText(r);
const periodsOf = (r) => (r.first_date ? [span.period(r, config.timezone)] : null);

/** Reicht der Bestand? */
const claim = (conn, r) => (r.product_id ? provider.check(conn, { itemId: r.id, rows: [r], periods: periodsOf(r), lang: r.lang }) : null);

/* ---------- Positionsart ---------- */

const cart = {
  managed: true, // auch eine Anfrage führt der Auftrag selbst

  async prepare(pos, { lang }) {
    const T = (key, vars) => i18n.t(lang, key, vars);
    const errors = {};
    const s = (v) => (v == null || typeof v === 'object' ? '' : String(v));
    const body = Object.fromEntries(['first_date', 'last_date', 'start_time', 'end_time', 'price_group'].map((k) => [k, s(pos[k])]));
    const read = text(body.first_date) ? span.read(body, { lang }) : null;
    const v = read && !Object.keys(read.errors).length ? read.v : null;
    const { data, list } = await offers(lang, v);
    const o = list.find((x) => x.id === pos.ref);
    if (!o) return { state: 'unavailable', title: null, reasons: [T('cart.gone')] };
    if (isLoan(o) && !v) Object.assign(errors, read ? read.errors : { first_date: T('room.err.date') });
    const n = int(s(pos.quantity == null ? 1 : pos.quantity), { min: 1, max: 100000 });
    if (n.error || !n.value) errors.quantity = T('addons.err.quantity', { name: o.name });
    else if (maxOf(o) && n.value > maxOf(o)) errors.quantity = T('addons.err.max', { name: o.name, max: maxOf(o) });
    const group = text(body.price_group);
    const several = o.options.length > 1;
    if (group ? o.options.length && !o.options.some((x) => x.key === group) : several) errors.price_group = T('room.err.price_group');
    const period = isLoan(o) ? v : null;
    const base = { title: o.name, when: period ? span.text(period, lang) : null, price_groups: several ? o.options.map((x) => ({ key: x.key, label: x.label, text: x.text })) : [] };
    if (errors.quantity || errors.first_date || errors.last_date || errors.start_time || errors.end_time) return { ...base, state: null, errors };
    if (o.left === 0) return { ...base, state: 'unavailable', reasons: [T('addons.err.sold_out', { name: o.name })], errors };
    if (o.left != null && n.value > o.left) errors.quantity = T('addons.err.left', { name: o.name, n: o.left });
    const row = provider.row(data, o, { quantity: n.value, group });
    // Preis hängt an einer Dauer, die fehlt (pro Stunde ohne Uhrzeiten): Das Team nennt ihn
    const open = data.amounts && !o.free && !Number.isFinite(row.total_cents);
    if (open) Object.assign(row, { unit: null, units: 1, unit_amount_cents: null, total_cents: null, status: 'requested' });
    // Ohne das Modul „Preise“ kennt niemand den Preis
    const request = row.status === 'requested' || !data.amounts;
    const cents = data.amounts ? row.total_cents : null;
    return {
      ...base, title: titleOf(row), state: request ? 'request' : 'direct', directText: isLoan(o) ? 'cart.state.reserved' : 'cart.state.ordered', errors, cents, quantity: n.value,
      lines: [{ label: titleOf(row), total_cents: cents, tax_rate: row.tax_rate }],
      pay: cents > 0 ? usablePayment((await repo.settings()).payment_options) : null, address: !o.free, options: (await repo.settings()).payment_options, handover: true,
      needs: { products: [o.id] }, data: { id: crypto.randomUUID(), row, period },
    };
  },

  /** status: requested | pending | confirmed */
  async place(conn, x, { orderId, status, hold_until, lang }) {
    const { id, row, period } = x.data;
    await orders.addItem(conn, { id, order_id: orderId, kind: 'product', label: row.label, total_cents: x.cents });
    const r = { id, product_id: row.product_id, quantity: row.quantity, unit: row.unit, units: row.units, unit_amount_cents: row.unit_amount_cents, tax_rate: row.tax_rate,
      price_group_key: row.price_group_key || null, price_group_label: row.price_group_label || null, status, hold_until, ...(period ? pickSpan(period) : {}) };
    if (status !== 'requested') await claim(conn, { ...r, label: row.label, lang });
    await conn.query('INSERT INTO product_sales SET ?', [r]);
    return id;
  },
};
const pickSpan = (v) => ({ first_date: v.first_date, last_date: v.last_date, start_time: v.start_time, end_time: v.end_time });

const flow = {
  needs: async (id) => ({ products: [(await one(id)).product_id].filter(Boolean) }),
  async take(conn, id, { status, hold_until, force = false }) {
    if (!force) await claim(conn, await one(id, conn));
    await update(conn, id, { status, hold_until });
  },
  set: (conn, id, status, { reply = null } = {}) => update(conn, id, { status, hold_until: null, ...(reply ? { reply } : {}) }),
  /** Vereinbarter Preis für die ganze Position */
  async price(conn, id, cents, rate) {
    const r = await one(id, conn);
    if (cents === r.total_cents && (rate == null || rate === r.tax_rate)) return;
    await update(conn, id, { unit: 'flat', units: 1, unit_amount_cents: cents, tax_rate: rate != null ? rate : r.tax_rate != null ? r.tax_rate : config.defaultTaxRate, price_group_key: null, price_group_label: null });
    await orders.setItemTotal(conn, id, cents);
  },
  announce: (id, status, { from }) => events.emit('product.sold', { id, status, from: from || null }),
};

/** Übergeben, zurück: für das Team */
const ACTIONS = {
  hand_over: { label: 'Als übergeben markieren', set: { handed_over_at: true }, when: (r) => !r.handed_over_at },
  take_back: { label: 'Ist zurück', set: { returned_at: true }, when: (r) => r.handed_over_at && r.product_kind === 'loan' && !r.returned_at },
  undo: { label: 'Rückgängig', set: { handed_over_at: null, returned_at: null }, when: (r) => !!r.handed_over_at },
};

const kind = {
  kind: 'product', module: 'products', area: 'products', label: 'Produkt', plural: 'Produkte', listUrl: null, create: null,
  states: STATES, table: 'product_sales', inactive: ['cancelled', 'declined', 'expired'],
  async load(id, { conn, lang } = {}) {
    const r = await one(id, conn);
    if (!r) return null;
    const stamp = r.returned_at ? `zurück am ${time.formatInZone(r.returned_at, config.timezone)}` : r.handed_over_at ? `übergeben am ${time.formatInZone(r.handed_over_at, config.timezone)}` : null;
    return {
      title: titleOf(r), from: r.first_date, to: r.last_date, when: whenOf(r, lang || i18n.MAIN), status: r.status, state: STATES[r.status], hold_until: r.status === 'pending' ? r.hold_until : null,
      status_text: lang && lang !== i18n.MAIN ? i18n.t(lang, `sale.status.${r.status}`) : STATUSES[r.status], reply: r.reply, stamp, product_id: r.product_id,
      actions: r.status === 'confirmed' ? Object.entries(ACTIONS).filter(([, a]) => a.when(r)).map(([key, a]) => ({ key, label: a.label })) : [],
    };
  },
  async lines(id, conn) {
    const r = await one(id, conn);
    const when = whenOf(r, i18n.pick(r.lang));
    const l = addons.line(r);
    return [{ ...l, kind: 'participation', price_group_label: r.price_group_label, label: when ? `${l.label}, ${when}` : l.label, total_cents: r.total_cents }];
  },
  async describe(ids) {
    return Object.fromEntries((await find(ids)).map((r) => [r.id, { title: titleOf(r), status: r.status, status_text: STATUSES[r.status], detail: whenOf(r, i18n.MAIN) || '' }]));
  },
  adminUrl: (id) => `/admin/orders/item/${id}`,
  holding: { always: ['confirmed'], until: ['pending'] },
  async periods(ids, range, conn = db) {
    return Object.fromEntries((await find(ids, conn)).map((r) => [r.id, periodsOf(r) || []]));
  },
  async action(id, name, user) {
    const a = ACTIONS[name];
    const r = await one(id);
    if (!a || !r) throw new HttpError(404, 'Unbekannte Aktion');
    if (r.status !== 'confirmed' || !a.when(r)) throw new ValidationError({ action: 'Der Stand hat sich inzwischen geändert. Bitte neu ansehen.' });
    await update(db, id, Object.fromEntries(Object.entries(a.set).map(([k, v]) => [k, v ? new Date() : null])));
  },
  cart, flow,
};

/** Zeilen für den Bericht; mit einem Filter auf Termine oder Orte passt nichts Einzelnes */
async function reportRows(f, products) {
  if (f.event || f.occurrence || f.location || f.category || !f.statusList.length) return [];
  const [ids] = await db.query('SELECT id FROM product_sales WHERE status IN (?)', [f.statusList]);
  const day = (d) => new Date(d).toLocaleDateString('sv-SE', { timeZone: config.timezone });
  const [from, to] = f.day ? [f.day, f.day] : [f.from, f.to];
  const inside = (a, b) => (!from || b >= from) && (!to || a <= to);
  return (await find(ids.map((r) => r.id))).filter((r) => {
    const p = products.get(r.product_id);
    if (f.extra.product && r.product_id !== f.extra.product) return false;
    if (f.extra.group && !(p && p.group_id === f.extra.group)) return false;
    return r.first_date ? inside(r.first_date, r.last_date) : (!r.handed_over_at && !f.day) || inside(day(r.created_at), day(r.created_at));
  }).map((r) => ({
    date: day(r.created_at), product: products.has(r.product_id) ? products.get(r.product_id).name : r.label, when: whenOf(r, i18n.MAIN) || '', quantity: r.quantity,
    status: r.returned_at ? 'Zurück' : r.handed_over_at ? 'Übergeben' : STATUSES[r.status], number: r.number, name: `${r.last_name} ${r.first_name}`, company: r.company || '', _href: kind.adminUrl(r.id),
  })).sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number));
}

/* ---------- API ----------
 * GET /api/products       Produkte, die es einzeln gibt (Ware, Leihgegenstände)
 * GET /api/products/:id   eines davon; Leihgegenstand mit ?first_date=&start_time=&last_date=&end_time= samt Preis und Bestand für diesen Zeitraum
 * Gekauft wird über den Warenkorb (orders/cart.routes.js), Position { kind: 'product', ref, quantity, … }
 */
const express = require('express');
const { asyncHandler } = require('../../lib/errors');
const api = express.Router();
api.get('/', asyncHandler(async (req, res) => {
  const lang = i18n.pick(req.lang);
  res.json({ data: (await offers(lang)).list.map((o) => offerToApi(o, lang)) });
}));
api.get('/:id', asyncHandler(async (req, res) => {
  const lang = i18n.pick(req.lang);
  const q = Object.fromEntries(['first_date', 'last_date', 'start_time', 'end_time'].map((k) => [k, typeof req.query[k] === 'string' ? req.query[k] : '']));
  const read = q.first_date ? span.read(q, { lang }) : null;
  const bad = !!read && Object.keys(read.errors).length > 0;
  const o = (await offers(lang, read && !bad ? read.v : null)).list.find((x) => x.id === req.params.id);
  if (!o) throw new HttpError(404, 'Produkt nicht gefunden');
  res.set('Cache-Control', 'no-store').status(bad && isLoan(o) ? 422 : 200).json(bad && isLoan(o) ? { error: 'validation', errors: read.errors }
    : { data: { ...offerToApi(o, lang), when_text: isLoan(o) && read ? span.text(read.v, lang) : null } });
}));

module.exports = { kind, api, offers, reportRows };
