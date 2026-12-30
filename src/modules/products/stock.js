// Bestand: Ware wird verbraucht (insgesamt verfügbar), Leihgegenstände und Dienstleistungen sind nur zur selben Zeit begrenzt.
// Es zählt, was an Aufträgen hängt, die gelten oder für eine Zahlung gehalten werden. Nichts wird mitgezählt gespeichert:
// Nach einem Storno ist es von selbst wieder da.
const db = require('../../db/pool');
const kinds = require('../orders/kinds');

/** Höchste gleichzeitige Menge in den Zeiträumen. uses: [{ n, periods }] */
function peak(uses, periods) {
  let max = 0;
  const hits = (p, q) => p.from < q.to && q.from < p.to;
  const near = uses.map((u) => ({ n: u.n, periods: u.periods.filter((p) => periods.some((q) => hits(p, q))) })).filter((u) => u.periods.length);
  // Die Menge steigt nur an einem Beginn: dort nachsehen
  const starts = [...periods, ...near.flatMap((u) => u.periods)].map((p) => p.from);
  for (const t of new Set(starts)) {
    if (!periods.some((q) => q.from <= t && t < q.to)) continue;
    max = Math.max(max, near.reduce((s, u) => s + (u.periods.some((p) => p.from <= t && t < p.to) ? u.n : 0), 0));
  }
  return max;
}

/**
 * Vergeben je Produkt → { [id]: Menge }. products: [{ id, kind }], periods: [{ from, to }] in ms (null: Leihgegenstände fehlen im Ergebnis),
 * except: Position, die nicht mitzählt
 */
async function used(products, periods, { conn = db, except = null } = {}) {
  const list = products.filter((p) => p.kind === 'goods' || (periods && periods.length));
  const out = Object.fromEntries(list.map((p) => [p.id, 0]));
  if (!list.length) return out;
  const [rows] = await conn.query(
    `SELECT a.product_id, oi.id, oi.kind, SUM(a.quantity) AS n FROM order_addons a JOIN order_items oi ON oi.id = a.item_id
      WHERE a.status = 'active' AND a.product_id IN (?) AND ${kinds.holdingSql('oi')}${except ? ' AND oi.id <> ?' : ''} GROUP BY a.product_id, oi.id, oi.kind`,
    [list.map((p) => p.id), new Date(), ...(except ? [except] : [])]);
  // Einzeln verkauft bzw. verliehen
  const [sold] = await conn.query(
    `SELECT s.product_id, oi.id, oi.kind, s.quantity AS n FROM product_sales s JOIN order_items oi ON oi.id = s.id WHERE s.product_id IN (?) AND ${kinds.holdingSql('oi')}${except ? ' AND oi.id <> ?' : ''}`,
    [list.map((p) => p.id), new Date(), ...(except ? [except] : [])]);
  rows.push(...sold);
  const timed = new Set(list.filter((p) => p.kind !== 'goods').map((p) => p.id));
  for (const r of rows) if (!timed.has(r.product_id)) out[r.product_id] += Number(r.n);
  const mine = rows.filter((r) => timed.has(r.product_id));
  if (!mine.length) return out;
  const range = { from: Math.min(...periods.map((p) => p.from)), to: Math.max(...periods.map((p) => p.to)) };
  const spans = {};
  for (const kind of new Set(mine.map((r) => r.kind))) {
    Object.assign(spans, await kinds.get(kind).periods([...new Set(mine.filter((r) => r.kind === kind).map((r) => r.id))], range, conn));
  }
  for (const id of timed) out[id] = peak(mine.filter((r) => r.product_id === id).map((r) => ({ n: Number(r.n), periods: spans[r.id] || [] })), periods);
  return out;
}

const lock = (conn, ids) => conn.query('SELECT id FROM products WHERE id IN (?) ORDER BY id FOR UPDATE', [ids]);

module.exports = { peak, used, lock };
