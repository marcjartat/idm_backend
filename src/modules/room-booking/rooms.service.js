const crypto = require('crypto');
const db = require('../../db/pool');
const { withTransaction } = require('../../db/pool');
const modules = require('../../lib/modules');
const locations = require('../locations/locations.service');
const { parseMoney, moneyInput } = require('./price');
const { text, int, lengthErrors } = require('../../lib/input');
const { HttpError, ValidationError } = require('../../lib/errors');

const tr = require('../../lib/translations').create({
  table: 'room_combination_translations', idColumn: 'combination_id', fields: { name: { max: 255 } },
});

const list = (v) => [...new Set([].concat(v || []).map(String))];

/** Erreichbarkeit je Gruppe von Orten aus dem Modul Raumpläne; ohne das Modul null */
async function reach(groups) {
  if (!modules.isEnabled('floor-plans')) return null;
  return modules.all().find((m) => m.name === 'floor-plans').effectsFor(groups);
}

/* ---------- Einzeln buchbare Räume ---------- */

/** Map Ort → { is_active, price_day_cents, price_hour_cents }; entzogene Freigaben bleiben mit is_active 0 stehen */
async function bookable() {
  const [rows] = await db.query('SELECT * FROM bookable_rooms');
  return new Map(rows.map((r) => [r.location_id, r]));
}

/** Alle Orte als Baum mit Freigabe; deaktivierte nur, wenn sie freigegeben sind */
async function overview(body = null) {
  const [tree, rows] = await Promise.all([locations.loadTree(), bookable()]);
  const open = new Set([...rows.values()].filter((r) => r.is_active).map((r) => r.location_id));
  const nodes = tree.flat.filter((n) => !n.is_online && (n.is_active || open.has(n.id)));
  const picked = body ? new Set(list(body.rooms)) : open; // nach Fehlern die Eingaben
  const price = (id, key, col) => (body ? body[`${key}_${id}`] || '' : moneyInput(rows.has(id) ? rows.get(id)[col] : null));
  const info = await reach(nodes.map((n) => [n.id]));
  return nodes.map((n, i) => ({
    id: n.id, name: n.name, depth: n.depth, type: n.type_label, capacity: n.capacity, active: !!n.is_active,
    bookable: picked.has(n.id), day: price(n.id, 'day', 'price_day_cents'), hour: price(n.id, 'hour', 'price_hour_cents'), through: info ? info[i].needed.map((x) => x.name) : [],
  }));
}

/** Freigaben setzen: genau diese Orte sind danach einzeln buchbar */
async function setBookable(body, user) {
  const { byId } = await locations.loadTree();
  const want = new Set(list(body.rooms).filter((id) => byId.has(id) && !byId.get(id).is_online));
  const have = await bookable();
  const errors = {};
  const prices = new Map();
  for (const id of new Set([...want, ...have.keys()])) {
    // Fehlt das Feld (nicht angezeigt), bleibt der Preis, wie er ist
    const old = have.get(id) || {};
    const cents = (key, col) => (body[`${key}_${id}`] === undefined ? (old[col] == null ? null : old[col]) : parseMoney(body[`${key}_${id}`]));
    const p = [cents('day', 'price_day_cents'), cents('hour', 'price_hour_cents')];
    if (p.includes(undefined)) errors[id] = 'Bitte einen Betrag wie 480,00 angeben.';
    prices.set(id, p);
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  await withTransaction(async (conn) => {
    for (const [id, p] of prices) {
      await conn.query(`INSERT INTO bookable_rooms (location_id, is_active, price_day_cents, price_hour_cents, created_by_user_id) VALUES (?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE is_active = VALUES(is_active), price_day_cents = VALUES(price_day_cents), price_hour_cents = VALUES(price_hour_cents)`, [id, want.has(id) ? 1 : 0, ...p, user.id]);
    }
  });
}

/* ---------- Kombinationen ---------- */

async function combinations({ withReach = true } = {}) {
  const [rows] = await db.query('SELECT * FROM room_combinations ORDER BY is_active DESC, name');
  const [parts] = await db.query('SELECT combination_id, location_id FROM room_combination_rooms');
  const { flat } = await locations.loadTree();
  const out = rows.map((c) => {
    const ids = new Set(parts.filter((p) => p.combination_id === c.id).map((p) => p.location_id));
    return { ...c, rooms: flat.filter((n) => ids.has(n.id)) };
  });
  const info = withReach ? await reach(out.map((c) => c.rooms.map((n) => n.id))) : null;
  return out.map((c, i) => ({ ...c, reach: info ? info[i] : null }));
}

async function getOr404(id) {
  const c = (await combinations()).find((x) => x.id === id);
  if (!c) throw new HttpError(404, 'Kombination nicht gefunden');
  return c;
}

async function readInput(body, existing) {
  const errors = {};
  const v = { name: text(body.name), is_active: existing ? (body.is_active === '1' ? 1 : 0) : 1 };
  if (!v.name) errors.name = 'Bitte einen Namen angeben.';
  Object.assign(errors, lengthErrors(v, { name: 255 }));
  const cap = int(body.capacity, { min: 1, max: 1000000 });
  if (cap.error) errors.capacity = cap.error;
  v.capacity = cap.value;
  for (const k of ['day', 'hour']) {
    v[`price_${k}_cents`] = parseMoney(body[`price_${k}`]);
    if (v[`price_${k}_cents`] === undefined) errors[`price_${k}`] = 'Bitte einen Betrag wie 480,00 angeben.';
  }

  const { byId } = await locations.loadTree();
  const before = new Set(existing ? existing.rooms.map((n) => n.id) : []);
  const ids = list(body.rooms);
  const nodes = ids.map((id) => byId.get(id));
  if (nodes.some((n) => !n || n.is_online || (!n.is_active && !before.has(n.id)))) errors.rooms = 'Einen der Räume gibt es nicht mehr oder er ist deaktiviert.';
  else if (nodes.length < 2) errors.rooms = 'Bitte mindestens zwei Räume wählen.';
  else {
    const chosen = new Set(ids);
    const inner = nodes.find((n) => n.ancestors.some((a) => chosen.has(a.id)));
    if (inner) errors.rooms = `„${inner.name}“ gehört schon zu „${inner.ancestors.find((a) => chosen.has(a.id)).name}“. Bitte nur eines von beiden wählen.`;
    else {
      const twin = (await combinations()).find((c) => (!existing || c.id !== existing.id) && c.rooms.length === ids.length && c.rooms.every((n) => chosen.has(n.id)));
      if (twin) errors.rooms = `Genau diese Räume gibt es schon als „${twin.name}“.`;
    }
  }
  const t = tr.read(body);
  Object.assign(errors, t.errors);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return { values: v, ids, trValues: t.values };
}

async function saveRooms(conn, id, ids) {
  await conn.query('DELETE FROM room_combination_rooms WHERE combination_id = ?', [id]);
  await conn.query('INSERT INTO room_combination_rooms (combination_id, location_id) VALUES ?', [ids.map((x) => [id, x])]);
}

async function create(body, user) {
  const { values: v, ids, trValues } = await readInput(body, null);
  const id = crypto.randomUUID();
  await withTransaction(async (conn) => {
    await conn.query('INSERT INTO room_combinations SET ?', [{ id, ...v, created_by_user_id: user.id, updated_by_user_id: user.id }]);
    await saveRooms(conn, id, ids);
    await tr.save(conn, id, trValues, user.id);
  });
  return id;
}

async function update(id, body, user) {
  const { values: v, ids, trValues } = await readInput(body, await getOr404(id));
  await withTransaction(async (conn) => {
    await conn.query('UPDATE room_combinations SET ?, updated_at = NOW(3) WHERE id = ?', [{ ...v, updated_by_user_id: user.id }, id]);
    await saveRooms(conn, id, ids);
    await tr.save(conn, id, trValues, user.id);
  });
}

async function remove(id) {
  await getOr404(id);
  const [[r]] = await db.query('SELECT COUNT(*) AS n FROM room_requests WHERE combination_id = ?', [id]);
  if (Number(r.n)) throw new ValidationError({ delete: `Zu dieser Kombination gibt es ${r.n} Anfrage(n). Deaktivieren Sie sie stattdessen.` });
  await db.query('DELETE FROM room_combinations WHERE id = ?', [id]);
}

const toForm = (c) => ({ name: c.name, capacity: c.capacity == null ? '' : String(c.capacity), is_active: c.is_active ? '1' : '', price_day: moneyInput(c.price_day_cents), price_hour: moneyInput(c.price_hour_cents), rooms: c.rooms.map((n) => n.id) });

/** Orte zur Auswahl im Formular; bereits gewählte auch, wenn sie deaktiviert sind */
async function choices(selected) {
  const chosen = new Set(list(selected));
  const { flat } = await locations.loadTree();
  return flat.filter((n) => !n.is_online && (n.is_active || chosen.has(n.id)))
    .map((n) => ({ id: n.id, name: n.name, depth: n.depth, type: n.type_label, capacity: n.capacity, checked: chosen.has(n.id) }));
}

module.exports = { tr, reach, list, overview, setBookable, combinations, getOr404, create, update, remove, toForm, choices };
