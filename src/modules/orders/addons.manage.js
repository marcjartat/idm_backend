// Zusätze eines bestehenden Auftrags durch das Team: hinzufügen, Menge ändern, entfernen, offene zusagen oder ablehnen.
// Danach stimmen Summe, Rabatt, Rechnung und Zahlung wieder (kinds.retotal, sections.onReduce).
const db = require('../../db/pool');
const { withTransaction } = require('../../db/pool');
const events = require('../../lib/events');
const { text, int } = require('../../lib/input');
const { HttpError, ValidationError } = require('../../lib/errors');
const kinds = require('./kinds');
const repo = require('./orders.repository');
const addons = require('./addons');

const fail = (msg) => { throw new ValidationError({ addons: msg }); };
const NEED_PRICE = 'Bitte einen Preis angeben. 0 = ohne Berechnung.';

async function itemOr404(itemId) {
  const [[it]] = await db.query('SELECT * FROM order_items WHERE id = ?', [itemId]);
  if (!it || !kinds.isOn(it.kind)) throw new HttpError(404, 'Position nicht gefunden');
  return it;
}

async function change(itemId, user, body, fn) {
  if (!addons.isOn()) fail('Das Modul „Produkte“ ist ausgeschaltet.');
  const it = await itemOr404(itemId);
  const k = kinds.get(it.kind);
  const { state } = await k.load(itemId, {});
  if (state === 'waiting') fail('Die Online-Zahlung läuft noch. Zusätze lassen sich danach ändern.');
  if (!['open', 'fixed'].includes(state)) fail('Der Auftrag ist beendet.');
  const context = await k.addonContext(itemId);
  const before = await addons.list(itemId);
  // plan: { insert: [Zeilen], update: [[id, Werte]], claim: Zeilen, deren Bestand zu prüfen ist }
  const plan = await fn({ rows: before, context });
  const claim = plan.claim || [];
  const r = await addons.inLine(claim, () => withTransaction(async (conn) => {
    await addons.lock(conn, claim);
    await repo.lock(conn, it.order_id);
    const fresh = await addons.list(itemId, conn);
    if (JSON.stringify(fresh) !== JSON.stringify(before)) fail('Die Zusätze haben sich inzwischen geändert. Bitte neu ansehen.');
    if (plan.insert) await addons.insert(conn, itemId, plan.insert);
    for (const [id, v] of plan.update || []) await addons.update(conn, id, v);
    if (claim.length) {
      const [held] = await conn.query(`SELECT 1 FROM order_items oi WHERE oi.id = ? AND ${kinds.holdingSql('oi')}`, [itemId, new Date()]);
      const ids = new Set(claim.map((x) => x.product_id));
      if (held.length) await addons.check(conn, { itemId, rows: (await addons.list(itemId, conn)).filter((x) => ids.has(x.product_id)), periods: context.periods, force: body.force === '1', message: (name, n) => `${name}: Der Bestand reicht für höchstens ${n} in diesem Auftrag.` });
    }
    return k.retotal(conn, itemId, user, addons.sumOf(before.filter((x) => x.status === 'active')));
  }));
  const notify = body.notify === '1';
  const e = { id: it.order_id, itemId, notify, userId: user.id };
  if (state === 'fixed' && r.confirm) await events.emit('order.confirmed', e);
  else await events.emit('order.changed', e);
  await events.emit('order.addons', e);
}

/** Preis aus dem Formular: { total (null = keine Angabe), rate } */
function readPrice(body) {
  const { parseAmount, parseRate } = require('../pricing/pricing.service');
  const a = parseAmount(body.price);
  if (a.error) fail(a.error);
  let rate = null;
  if (text(body.tax_rate)) {
    const x = parseRate(body.tax_rate);
    if (x.error) fail(x.error);
    rate = x.value;
  }
  return { total: a.value, rate };
}
/** Frei vereinbarter Betrag für die ganze Zeile */
const agreed = ({ total, rate }, fallback) => ({ unit: 'flat', units: 1, unit_amount_cents: total, total_cents: total, tax_rate: rate != null ? rate : fallback, price_group_key: null, price_group_label: null });

function readQuantity(raw) {
  const n = int(raw, { min: 1, max: 100000 });
  if (n.error || !n.value) fail('Bitte eine Menge ab 1 angeben.');
  return n.value;
}

const rowOr404 = (rows, id, statuses) => {
  const r = rows.find((x) => x.id === id);
  if (!r) throw new HttpError(404, 'Zusatz nicht gefunden');
  if (!statuses.includes(r.status)) fail('Der Zusatz hat inzwischen einen anderen Stand. Bitte neu ansehen.');
  return r;
};

const actions = {
  add: (itemId, _, body, user) => change(itemId, user, body, async ({ context }) => {
    const data = await addons.form({ ...context, admin: true, all: true, names: false });
    const o = data && data.offers.find((x) => x.id === String(body.product || ''));
    if (!o) fail('Bitte einen Zusatz wählen.');
    const row = addons.provider().row(data, o, { quantity: readQuantity(body.quantity || '1'), group: context.group });
    const price = readPrice(body);
    if (price.total != null && data.amounts) Object.assign(row, agreed(price, o.defaultTax));
    else if (data.amounts && row.total_cents == null) fail(`${o.name}: ${NEED_PRICE}`);
    row.status = 'active';
    return { insert: [row], claim: [row] };
  }),
  quantity: (itemId, id, body, user) => change(itemId, user, body, ({ rows }) => {
    const r = rowOr404(rows, id, ['active', 'requested']);
    const quantity = readQuantity(body.quantity);
    if (quantity === r.quantity) return {};
    const v = { quantity, by_persons: 0 };
    return { update: [[id, { ...v, total_cents: addons.totalFor({ ...r, quantity }) }]], claim: r.status === 'active' && quantity > r.quantity ? [r] : [] };
  }),
  accept: (itemId, id, body, user) => change(itemId, user, body, async ({ rows, context }) => {
    const r = rowOr404(rows, id, ['requested']);
    const price = readPrice(body);
    const amounts = !context.external && require('../../lib/modules').isEnabled('pricing');
    const v = { status: 'active' };
    if (amounts && price.total != null && (price.total !== r.total_cents || price.rate != null)) Object.assign(v, agreed(price, r.tax_rate != null ? r.tax_rate : require('../../config').defaultTaxRate));
    else if (amounts && r.total_cents == null) fail(`${r.label}: ${NEED_PRICE}`);
    return { update: [[id, v]], claim: [{ ...r, ...v }] };
  }),
  decline: (itemId, id, body, user) => change(itemId, user, body, ({ rows }) => ({ update: [[rowOr404(rows, id, ['requested']).id, { status: 'declined' }]] })),
  remove: (itemId, id, body, user) => change(itemId, user, body, ({ rows }) => ({ update: [[rowOr404(rows, id, ['active']).id, { status: 'cancelled' }]] })),
};

/* ---------- Anzeige ---------- */

/** Abschnitt „Zusätze“ auf den Seiten eines Auftrags (orders/sections.js) */
async function rowsOf(order) {
  const items = (await repo.itemsFor(order.id)).filter((i) => kinds.isOn(i.kind) && kinds.get(i.kind).addonContext && !i.ended_at && (!order.onlyItem || i.id === order.onlyItem));
  const rows = await addons.list(items.map((i) => i.id));
  return items.map((it) => ({ it, k: kinds.get(it.kind), rows: rows.filter((r) => r.item_id === it.id) }));
}

const withNames = async (g) => {
  if (!g.k.personNames || !g.rows.some((r) => r.participant_id)) return g.rows;
  const names = await g.k.personNames(g.it.id);
  return g.rows.map((r) => ({ ...r, person: names[r.participant_id] || null }));
};

async function adminData(order) {
  const groups = [];
  for (const g of await rowsOf(order)) {
    const { state } = await g.k.load(g.it.id, {});
    const editable = addons.isOn() && ['open', 'fixed'].includes(state);
    const context = editable ? await g.k.addonContext(g.it.id) : null;
    const data = editable ? await addons.form({ ...context, admin: true, all: true, names: false }) : null;
    const offers = data ? data.offers : [];
    if (!g.rows.length && !offers.length) continue;
    const input = (c) => (c == null ? '' : (c / 100).toFixed(2).replace('.', ','));
    groups.push({
      title: g.it.label, base: `${g.k.adminUrl(g.it.id)}/addons`, editable, offers, amounts: !!(data && data.amounts), external: !!(context && context.external),
      rows: (await withNames(g)).map((r) => ({ ...r, status_text: addons.STATUSES[r.status], total_text: r.total_cents == null ? null : addons.money(r.total_cents), price: input(r.total_cents) })),
    });
  }
  return groups.length ? { groups, paid: order.payment_status === 'paid', mails: require('../../lib/modules').isEnabled('messages') && !!order.email } : null;
}

async function publicData(order) {
  const rows = [];
  for (const g of await rowsOf(order)) {
    const listed = g.k.showsLines && order.payment_method !== 'external';
    rows.push(...(await withNames(g)).filter((r) => r.status !== 'cancelled' && !(listed && r.status === 'active')));
  }
  return rows.length ? { rows } : null;
}

async function apiData(order, lang) {
  const rows = [];
  for (const g of await rowsOf(order)) rows.push(...await withNames(g));
  const list = addons.toApi(rows, lang || order.lang);
  return list.length ? list : null;
}

module.exports = { actions, section: { name: 'addons', perItem: true, adminView: 'orders/_addons_admin', publicView: 'orders/_addons_public', adminData, publicData, apiData } };
