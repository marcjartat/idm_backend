// Zusätze (orders/addons.js) an Raumbuchungen: Zeitraum, Angebot des Raums und die Funktionen für orders/kinds.js.
// price_cents einer Raumbuchung ist der Raum allein, total_cents (Betrag der Position) der Raum samt Zusätzen.
const db = require('../../db/pool');
const config = require('../../config');
const i18n = require('../../lib/i18n');
const time = require('../../lib/time');
const { ValidationError } = require('../../lib/errors');
const locations = require('../locations/locations.service');
const addons = require('../orders/addons');
const orders = require('../orders/orders.repository');
const sections = require('../orders/sections');

/** Ebenen, auf denen Zusätze stehen können, vom nächsten zum entferntesten. nodes: Orte aus loadTree, combinationId: bei Kombinationen */
function levelsOf(nodes, combinationId = null) {
  if (!nodes.length) return combinationId ? [{ column: 'combination_id', id: combinationId }] : [];
  const up = [...nodes[0].ancestors].reverse().filter((a) => nodes.every((n) => n.ancestors.some((x) => x.id === a.id)));
  return [combinationId ? { column: 'combination_id', id: combinationId } : { column: 'location_id', id: nodes[0].id }, ...up.map((n) => ({ column: 'location_id', id: n.id }))];
}

const zoneOf = (tree, ids) => { const n = tree.byId.get(ids[0]); return (n && n.effective.timezone.value) || config.timezone; };

/** Raumbuchung bzw. gewünschter Zeitraum v in ms */
function periodOf(v, tz) {
  const at = (d, t) => time.localToUtc(d, t, tz).getTime();
  return { from: at(v.first_date, v.start_time), to: v.end_time ? at(v.last_date, v.end_time) : at(time.addDays(v.last_date, 1), null) };
}

/** Tage und Stunden; ohne Uhrzeiten sind Stunden offen */
function lengthOf(v) {
  const m = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const days = time.daysBetween(v.first_date, v.last_date) + 1;
  return { days, hours: v.start_time && v.end_time ? ((days - 1) * 1440 + m(v.end_time) - m(v.start_time)) / 60 : null };
}

/** Kontext für addons.form. t: Raum aus requests.targets, v: { first_date, start_time, last_date, end_time } oder null (noch kein Zeitraum) */
async function contextFor(t, v, opts = {}) {
  const tree = await locations.loadTree();
  const nodes = t.ids.map((id) => tree.byId.get(id)).filter(Boolean);
  const timezone = zoneOf(tree, t.ids);
  return {
    levels: levelsOf(nodes, t.kind === 'combination' ? t.id : null), names: false, external: false, ...opts,
    price: v ? { firstDate: v.first_date, timezone, locationIds: t.ids, ...lengthOf(v) } : null, periods: v ? [periodOf(v, timezone)] : null,
  };
}

const offer = async (t, v, opts) => (addons.isOn() ? addons.form(await contextFor(t, v, opts)) : null);
/** Auswahl aus den Feldern lesen. json: Anfrage über die API */
function choose(data, body, json, { persons, group }) {
  if (json) addons.fromJson(json, body, data);
  return addons.choose(data, body, { quantity: persons, group });
}

/* ---------- Zusagen, ändern ---------- */

/** Bestand prüfen, bevor der Raum fest bzw. gehalten wird. r: Raumbuchung (oder neue Angaben mit target), rows: ihre Zusätze */
async function claim(conn, r, rows, { force = false, lang } = {}) {
  if (!rows.some((x) => x.status === 'active')) return;
  const tree = await locations.loadTree();
  await addons.check(conn, { itemId: r.id, rows, periods: [periodOf(r, zoneOf(tree, r.target.ids))], force, lang });
}

/** Zusätze nach geändertem Zeitraum bzw. anderer Personenzahl */
const adjust = (rows, v) => addons.adjusted(rows, { persons: v.persons, ...lengthOf(v) });

async function saveAdjusted(conn, before, after) {
  for (const [i, x] of after.entries()) if (x !== before[i]) await addons.update(conn, x.id, { quantity: x.quantity, units: x.units, total_cents: x.total_cents });
}

/* ---------- Für orders/kinds.js ---------- */

const service = () => require('./requests.service');
const COLS = `r.id, r.location_id, r.combination_id, DATE_FORMAT(r.first_date, '%Y-%m-%d') AS first_date, DATE_FORMAT(r.last_date, '%Y-%m-%d') AS last_date, TIME_FORMAT(r.start_time, '%H:%i') AS start_time, TIME_FORMAT(r.end_time, '%H:%i') AS end_time`;

async function periods(ids, range, conn = db) {
  if (!ids.length) return {};
  // Ein Tag Rand wegen der Zeitzonen
  const near = range ? 'AND r.last_date >= ? AND r.first_date <= ?' : '';
  const day = (ms, n) => time.addDays(new Date(ms).toISOString().slice(0, 10), n);
  const [rows] = await conn.query(`SELECT ${COLS}, (SELECT MIN(cr.location_id) FROM room_combination_rooms cr WHERE cr.combination_id = r.combination_id) AS first_room FROM room_bookings r WHERE r.id IN (?) ${near}`,
    [ids, ...(range ? [day(range.from, -1), day(range.to, 1)] : [])]);
  const tree = await locations.loadTree();
  return Object.fromEntries(rows.map((r) => [r.id, [periodOf(r, zoneOf(tree, [r.location_id || r.first_room]))]]));
}

async function addonContext(id) {
  const r = await service().getOr404(id);
  return contextFor(r.target, r, { quantity: r.persons, group: r.price_group_key, lang: i18n.pick(r.lang) });
}

async function retotal(conn, id, user, oldSum) {
  const [r] = await service().find({ id, conn });
  // In der Position steht noch die alte Summe: der Raum allein ist sie ohne die Zusätze von vorher
  const old = r.total_cents;
  const total = old == null ? null : old - oldSum + await addons.sum(id, conn);
  if (['paid', 'refunded'].includes(r.payment_status) && total > (old || 0)) throw new ValidationError({ addons: 'Schon bezahlt: Ein Aufpreis lässt sich nicht mehr verrechnen. Bitte ohne Berechnung (Preis 0) ergänzen.' });
  await orders.setItemTotal(conn, id, total);
  if (r.status !== 'confirmed' || r.payment_options === 'external' || total === old) return { confirm: false };
  const problem = service().billingProblem(r, r.payment_options, total);
  if (problem) throw new ValidationError({ addons: `${problem} Bitte zuerst unter „Bearbeiten“ ergänzen.` });
  const settled = ['paid', 'refunded'].includes(r.payment_status);
  const status = settled ? r.payment_status : total > 0 ? 'open' : 'none';
  await orders.update(conn, r.order_id, { payment_status: status }, user ? user.id : null);
  const refund = r.payment_status === 'paid' ? Math.max(0, (old || 0) - (total || 0)) : 0;
  await sections.onReduce(conn, await orders.findById(r.order_id, conn), { oldTotal: old || 0, newTotal: total || 0, refund, user });
  return { confirm: r.payment_status === 'none' && status === 'open' && r.payment_options !== 'online' };
}

/** Raumbuchungen für den Bericht „Zusätze“; nach Veranstaltungen gefiltert gibt es keine */
async function reportItems(f) {
  if (f.event || f.occurrence || f.category) return [];
  const status = f.status ? [].concat(f.status) : ['requested', 'pending', 'confirmed'];
  const list = await service().find({ status, from: f.day || f.from || null, to: f.day || f.to || null });
  let hits = list.filter((r) => r.target);
  if (f.location) {
    const { byId } = await locations.loadTree();
    const n = byId.get(f.location);
    const inside = new Set(n ? [n.id, ...locations.descendantIds(n)] : []);
    hits = hits.filter((r) => r.target.ids.some((id) => inside.has(id)));
  }
  return hits.map((r) => ({ id: r.id, title: r.target.name, from: r.first_date, to: r.last_date, place: r.target.site || '', place_key: `${r.target.id}|${r.start_time || ''}` }));
}

module.exports = {
  levelsOf, offer, choose, claim, adjust, saveAdjusted,
  kind: { holding: { always: ['confirmed'], until: ['pending'] }, periods, addonContext, retotal, reportItems },
};
