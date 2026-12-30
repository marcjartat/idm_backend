const db = require('../../db/pool');
const { HttpError, ValidationError } = require('../../lib/errors');
const i18n = require('../../lib/i18n');
const repo = require('./orders.repository');
const kinds = require('./kinds');
const amounts = require('./amounts');
const flow = require('./flow');
const access = require('../../lib/access');

// Aufträge für Rechnung, Zahlung, Gutscheine und Nachrichten. Was die einzelnen Positionen können und wie ihre
// Seiten heißen, sagen die Module selbst (kinds.js).

/**
 * Auftrag samt Positionen → Spalten des Auftrags und
 *   items   Positionen: { id, kind, label, total_cents, title, from, to, status, status_text, state }
 *   title   Bezeichnung (mehrere Positionen: alle, durch Komma getrennt), label: „Buchung“ bzw. „Auftrag“
 *   from, to  gesamter Zeitraum
 *   managed Zahlung und Storno führt der Auftrag selbst (flow.js), z. B. aus dem Warenkorb
 *   fixed   alles, was noch läuft, ist fest zugesagt; waiting: etwas wartet auf die Online-Zahlung (hold_until: bis wann)
 */
async function load(id, { conn = db, lang = undefined } = {}) {
  const order = await repo.findById(id, conn);
  return order ? hydrate(order, { conn, lang }) : null;
}

async function hydrate(order, { conn = db, lang = undefined } = {}) {
  const items = [];
  for (const it of await repo.itemsFor(order.id, conn)) {
    const k = kinds.get(it.kind);
    const d = k ? await k.load(it.id, { conn, lang }) : null;
    items.push({ ...it, title: it.label, from: null, to: null, status: null, status_text: '', state: 'open', ...(d || {}) });
  }
  const live = running(items);
  const dates = (f) => live.map((i) => i[f]).filter(Boolean).sort();
  const waiting = live.filter((i) => i.state === 'waiting');
  return {
    ...order, items, managed: flow.isManaged(order),
    title: live.map((i) => i.title).join(', '),
    label: items.length === 1 && kinds.get(items[0].kind) ? kinds.get(items[0].kind).label : 'Auftrag',
    from: dates('from')[0] || null, to: dates('to').pop() || null,
    fixed: live.length > 0 && live.every((i) => i.state === 'fixed'),
    waiting: waiting.length > 0,
    hold_until: waiting.map((i) => i.hold_until).filter(Boolean).sort((a, b) => new Date(a) - new Date(b))[0] || null,
  };
}

/** Positionen, die noch laufen; ist alles beendet, alle (z. B. Geld zu einem schon stornierten Auftrag) */
function running(items) {
  const live = items.filter((i) => i.state !== 'ended');
  return live.length ? live : items;
}

/** Auftrag über den geheimen Link; 404 ohne Hinweis, ob es ihn gibt, und wenn das Modul seiner Positionen aus ist */
async function byToken(token) {
  const row = /^[A-Za-z0-9_-]{43}$/.test(String(token)) ? await repo.findByToken(token) : null;
  const order = row ? await hydrate(row) : null;
  if (!order || !order.items.some((i) => kinds.isOn(i.kind))) throw new HttpError(404, 'Buchung nicht gefunden');
  return order;
}

/** Preiszeilen aller Positionen (für Rechnungen und Nachrichten) */
async function lines(order, conn = db) {
  const out = [];
  for (const it of running(order.items)) {
    const k = kinds.get(it.kind);
    if (k) out.push(...await k.lines(it.id, conn));
  }
  return out;
}

/* ---------- Seiten ---------- */

// Die Seite, zu der ein Auftrag gehört, führt das Modul seiner ersten Position
const pageKind = (order) => (flow.isManaged(order) ? require('./order.pages') : kinds.get(order.items[0] && order.items[0].kind));
const ownAdminUrl = (id) => `/admin/orders/${id}`;

const adminUrl = (order) => {
  if (flow.isManaged(order)) return ownAdminUrl(order.id);
  const it = order.items[0];
  return it && kinds.isOn(it.kind) ? kinds.get(it.kind).adminUrl(it.id) : null;
};
const pagePath = (order) => pageKind(order).pagePath(order.access_token);
const pageUrl = (order) => pageKind(order).pageUrl(order.access_token);
const renderPublic = (req, res, order, opts) => pageKind(order).renderPublic(req, res, opts);

/** Seite des Auftrags in der Verwaltung mit Fehlermeldung zeigen */
async function renderAdmin(req, res, orderId, opts) {
  if (flow.isManaged(await repo.findById(orderId))) return require('./order.pages').renderAdmin(req, res, orderId, opts);
  const it = (await repo.itemsFor(orderId))[0];
  if (!it || !kinds.isOn(it.kind)) throw new HttpError(404, 'Auftrag nicht gefunden');
  return kinds.get(it.kind).renderAdmin(req, res, it.id, opts);
}

/** Nach einer Aktion zurück zum Auftrag in der Verwaltung */
async function adminRedirect(res, orderId, { notice, anchor, fallback }) {
  if (flow.isManaged(await repo.findById(orderId))) return res.redirect(`${ownAdminUrl(orderId)}?notice=${notice}#${anchor}`);
  const it = (await repo.itemsFor(orderId))[0];
  res.redirect(it && kinds.isOn(it.kind) ? `${kinds.get(it.kind).adminUrl(it.id)}?notice=${notice}#${anchor}` : fallback);
}

/**
 * Für Listen: { [Auftrag]: { title, url (null, wenn das Modul aus ist), kind, status, status_text, detail, states, discount_cents } }
 * Status und Adresse der ersten Position.
 */
async function describe(orderIds) {
  const ids = [...new Set(orderIds)];
  if (!ids.length) return {};
  const items = await repo.itemsOf(ids);
  const managed = await flow.managedAmong(ids);
  const info = {};
  for (const kind of new Set(items.map((i) => i.kind))) {
    const k = kinds.get(kind);
    if (k) Object.assign(info, await k.describe(items.filter((i) => i.kind === kind).map((i) => i.id)));
  }
  const out = {};
  for (const it of items) {
    const d = info[it.id] || { title: it.label, status: null, status_text: '' };
    const k = kinds.get(it.kind);
    const state = (k && k.states && k.states[d.status]) || null;
    const o = out[it.order_id];
    if (o) {
      o.title += `, ${d.title}`;
      o.states.push(state);
      o.discount_cents += d.discount_cents || 0;
    } else {
      out[it.order_id] = {
        title: d.title, status: d.status, status_text: d.status_text, discount_cents: d.discount_cents || 0,
        kind: it.kind, detail: d.detail || '', states: [state],
        url: managed.has(it.order_id) ? ownAdminUrl(it.order_id) : kinds.isOn(it.kind) ? kinds.get(it.kind).adminUrl(it.id) : null,
      };
    }
  }
  return out;
}

/* ---------- Online-Zahlung (für das Modul payments) ---------- */

/** Lässt sich der Auftrag jetzt online bezahlen? → Anbieter, die alle Positionen erlauben, oder null */
async function payable(order) {
  if (order.managed) return flow.payable(order);
  if (order.total_cents == null) return null; // Preis noch offen: nichts zu bezahlen
  let offered = null;
  for (const it of running(order.items)) {
    const k = kinds.get(it.kind);
    const list = k && k.payable ? await k.payable(it.id) : null;
    if (!list) return null;
    offered = offered ? offered.filter((p) => list.some((x) => x.key === p.key)) : list;
  }
  return offered;
}

async function hold(order, provider) {
  if (order.managed) return flow.hold(order.id, provider);
  for (const it of running(order.items)) await kinds.get(it.kind).hold(it.id, provider);
}

/** Lässt sich statt der offenen Online-Zahlung auf Rechnung wechseln? Nur, wenn alle Positionen es erlauben */
async function invoiceable(order) {
  if (order.managed) return flow.invoiceable(order);
  const items = running(order.items);
  if (!order.waiting) return false;
  for (const it of items) {
    const k = kinds.get(it.kind);
    if (!k || !k.invoiceable || !await k.invoiceable(it.id)) return false;
  }
  return true;
}

async function toInvoice(order) {
  if (!await invoiceable(order)) throw new ValidationError({ payment: i18n.t(order.lang, 'pay.err.no_invoice') });
  if (order.managed) return flow.toInvoice(order.id);
  for (const it of running(order.items)) await kinds.get(it.kind).toInvoice(it.id);
}

async function markPaid(orderId, { provider = null } = {}) {
  const order = await load(orderId);
  if (!order) throw new HttpError(404, 'Auftrag nicht gefunden');
  if (order.managed) return flow.markPaid(orderId, { provider });
  for (const it of running(order.items)) {
    const k = kinds.get(it.kind);
    if (k && k.markPaid) await k.markPaid(it.id, { provider });
  }
}

/** Betrag anteilig auf die laufenden Positionen aufteilen → [{ order_item_id, amount_cents }] (Rest bei der letzten) */
function split(order, cents) {
  const items = running(order.items);
  const sum = items.reduce((s, i) => s + (i.total_cents || 0), 0);
  let rest = cents;
  return items.map((it, i) => {
    const part = i === items.length - 1 ? rest : sum ? Math.round(cents * (it.total_cents || 0) / sum) : 0;
    rest -= part;
    return { order_item_id: it.id, amount_cents: part };
  });
}

/** Hinweise an der Bezahl-Box, passend zu dem, was reserviert ist */
const payTexts = (order) => (order.managed ? { held: 'cart.held', expired: 'cart.expired' } : (order.items.length && pageKind(order).payTexts) || { held: 'pay.held_until', expired: 'pay.expired_note' });

/* ---------- Liste in der Verwaltung ---------- */

const STATES = { open: 'Offen', waiting: 'Wartet auf Zahlung', fixed: 'Bestätigt', ended: 'Beendet' };
const PAGE = 50;

/** Aufträge der eingeschalteten Arten, deren Bereich die Person ansehen darf. q: { art, stand, zahlung, q, seite } */
async function list(q, user) {
  const on = kinds.enabled().filter((k) => access.can(user, k.area, 'read'));
  const kind = on.some((k) => k.kind === q.art) ? q.art : null;
  const state = STATES[q.stand] ? q.stand : null;
  const unpaid = q.zahlung === 'offen';
  const search = typeof q.q === 'string' ? q.q.trim().slice(0, 100) : '';
  const base = { kinds: kind ? [kind] : on.map((k) => k.kind), unpaid, q: search || null };
  const counts = {};
  for (const s of Object.keys(STATES)) counts[s] = await repo.count({ ...base, state: kinds.stateSql('oi', s) });
  const filter = { ...base, state: state ? kinds.stateSql('oi', state) : null };
  const total = await repo.count(filter);
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const page = Math.min(Math.max(1, parseInt(q.seite, 10) || 1), pages);
  const rows = await repo.list(filter, { limit: PAGE, offset: (page - 1) * PAGE });
  const info = await describe(rows.map((o) => o.id));
  return {
    orders: rows.map((o) => {
      const d = info[o.id] || { title: '', url: null, kind: null, detail: '', states: [], status: null, status_text: '' };
      const k = kinds.get(d.kind);
      return { ...o, ...d, kind_label: k ? k.label : '', mixed: new Set(d.states).size > 1 };
    }),
    kinds: on.map((k) => ({ kind: k.kind, label: k.plural || k.label, listUrl: k.listUrl || null, create: k.create && access.can(user, k.area, 'write') ? k.create : null })),
    kind, state, unpaid, q: search, counts, total, page, pages,
  };
}

module.exports = {
  ...amounts, STATES, list, payTexts,
  registerKind: kinds.registerKind, running, load, byToken, lines, adminUrl, pagePath, pageUrl, renderPublic, renderAdmin, adminRedirect, describe,
  payable, hold, invoiceable, toInvoice, markPaid, split,
};
