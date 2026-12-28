const crypto = require('crypto');
const db = require('../../db/pool');
const locations = require('../locations/locations.service');
const reach = require('./reach');
const { HttpError, ValidationError } = require('../../lib/errors');

const fail = (message) => { throw new ValidationError({ access: message }); };

async function all() {
  const [links] = await db.query('SELECT id, location_id AS a, other_location_id AS b, plan_id, x, y FROM location_links ORDER BY created_at, id');
  const [rows] = await db.query('SELECT location_id FROM location_passages');
  return { links, passages: new Set(rows.map((r) => r.location_id)) };
}

/** Zugänge und Baum für lib reach */
async function graph(tree) {
  return { ...(await all()), family: (id) => { const n = tree.byId.get(id); return n ? [id, ...locations.descendantIds(n)] : [id]; } };
}

const point = (body, plan) => {
  if (body.x == null || body.x === '') return { plan_id: null, x: null, y: null };
  const x = Number(body.x); const y = Number(body.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) fail('Ungültige Lage.');
  return { plan_id: plan.id, x, y };
};

/** Zwei Orte verbinden; ohne other_id ein Eingang von außen */
async function add(plan, body, user) {
  const { byId } = await locations.loadTree();
  const a = byId.get(String(body.location_id || ''));
  const b = body.other_id ? byId.get(String(body.other_id)) : null;
  if (!a || a.is_online || (body.other_id && (!b || b.is_online))) fail('Bitte einen Ort wählen.');
  if (b && a.id === b.id) fail('Bitte zwei verschiedene Orte wählen.');
  if (b && (a.ancestors.some((n) => n.id === b.id) || b.ancestors.some((n) => n.id === a.id))) fail(`„${a.name}“ und „${b.name}“ liegen ineinander und brauchen keinen Zugang.`);
  const { links } = await all();
  if (links.some((l) => (b ? (l.a === a.id && l.b === b.id) || (l.a === b.id && l.b === a.id) : l.a === a.id && !l.b)))
    fail(b ? `„${a.name}“ und „${b.name}“ sind schon verbunden.` : `„${a.name}“ hat schon einen Eingang.`);
  const p = point(body, plan);
  await db.query('INSERT INTO location_links (id, location_id, other_location_id, plan_id, x, y, created_by_user_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [crypto.randomUUID(), a.id, b ? b.id : null, p.plan_id, p.x, p.y, user.id]);
}

/** Lage im Plan ändern; für die Logik ohne Bedeutung */
async function place(plan, id, body) {
  const p = point(body, plan);
  const [r] = await db.query('UPDATE location_links SET plan_id = ?, x = ?, y = ? WHERE id = ?', [p.plan_id, p.x, p.y, id]);
  if (!r.affectedRows) throw new HttpError(404, 'Zugang nicht gefunden');
}

const remove = (id) => db.query('DELETE FROM location_links WHERE id = ?', [id]);

async function setPassage(body) {
  const node = (await locations.loadTree()).byId.get(String(body.location_id || ''));
  if (!node || node.is_online) fail('Bitte einen Ort wählen.');
  if (body.passage === '1') await db.query('INSERT IGNORE INTO location_passages (location_id) VALUES (?)', [node.id]);
  else await db.query('DELETE FROM location_passages WHERE location_id = ?', [node.id]);
}

/** Folgen je Gruppe gemeinsam belegter Orte → [{ cut, needed, noWay, apart }] mit id und Name.
 *  noWay: kein Weg von einem Eingang erfasst; apart: innerhalb der Gruppe nicht mit dem ersten Ort verbunden */
async function effectsFor(groups) {
  const tree = await locations.loadTree();
  const g = await graph(tree);
  const reached = reach.reachable(g);
  const named = (list) => list.map((id) => tree.byId.get(id)).filter(Boolean).map((n) => ({ id: n.id, name: n.name })).sort((a, b) => a.name.localeCompare(b.name, 'de'));
  return groups.map((group) => {
    const ids = group.filter((id) => tree.byId.has(id));
    const out = reach.effects(g, ids);
    // Ein Stockwerk hat selbst keinen Zugang; es zählt, ob einer seiner Räume einen hat
    const noWay = ids.filter((id) => !g.family(id).some((x) => reached.has(x)));
    return { cut: named(out.cut), needed: named(out.needed), noWay: named(noWay), apart: named(reach.apart(g, ids.filter((id) => !noWay.includes(id)))) };
  });
}

const effects = async (ids) => (await effectsFor([ids]))[0];

/** Angaben für einen Plan: Zugänge der eingezeichneten Orte, verbindbare Orte am selben Standort, Orte ohne Weg von einem Eingang */
async function forPlan(tree, node, marked) {
  const g = await graph(tree);
  const root = locations.rootOf(node);
  const known = reach.reachable(g);
  const links = g.links.filter((l) => marked.has(l.a) || marked.has(l.b));
  const site = tree.flat.filter((n) => !n.is_online && (n.id === root.id || n.ancestors.some((a) => a.id === root.id)));
  const extra = links.flatMap((l) => [l.a, l.b]).filter((id) => id && !site.some((n) => n.id === id)).map((id) => tree.byId.get(id)).filter(Boolean);
  return {
    links,
    places: [...site, ...new Set(extra)].map((n) => ({ id: n.id, name: n.name, path: n.path.slice(1).join(' · ') || n.name, active: !!n.is_active })),
    passages: [...g.passages].filter((id) => marked.has(id)),
    noWay: [...marked].filter((id) => !known.has(id)),
  };
}

module.exports = { add, place, remove, setPassage, effects, effectsFor, forPlan };
