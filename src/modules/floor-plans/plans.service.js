const crypto = require('crypto');
const db = require('../../db/pool');
const files = require('../files');
const locations = require('../locations/locations.service');
const links = require('./links.service');
const measures = require('./measures.service');
const { text, lengthErrors } = require('../../lib/input');
const { HttpError, ValidationError } = require('../../lib/errors');

/* ---------- Pläne ---------- */

const viewBox = (p) => [p.view_x, p.view_y, p.view_width, p.view_height];

async function list() {
  const [rows] = await db.query(
    `SELECT p.*, f.mime_type, (SELECT COUNT(*) FROM floor_plan_areas a WHERE a.plan_id = p.id) AS areas
       FROM floor_plans p JOIN files f ON f.id = p.file_id ORDER BY p.sort_order, p.name`);
  return rows.map((r) => ({ ...r, areas: Number(r.areas) }));
}

async function getOr404(id) {
  const plan = (await list()).find((p) => p.id === id);
  if (!plan) throw new HttpError(404, 'Raumplan nicht gefunden');
  return plan;
}

const uploadOf = (file) => { if (!file) throw new ValidationError({ upload: 'Bitte eine Datei wählen.' }); return file; };

async function create(body, file, user) {
  const errors = {};
  const tree = await locations.loadTree();
  const node = tree.byId.get(text(body.location_id));
  if (!node || node.is_online) errors.location_id = 'Bitte einen Ort wählen.';
  const name = text(body.name) || (node && node.name);
  Object.assign(errors, lengthErrors({ name }, { name: 255 }));
  if (!file) errors.upload = 'Bitte eine Datei wählen.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const g = await files.createGraphic(file, user.id);
  const id = crypto.randomUUID();
  try {
    await db.query(
      `INSERT INTO floor_plans (id, location_id, name, file_id, view_x, view_y, view_width, view_height, created_by_user_id, updated_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [id, node.id, name, g.id, ...g.viewBox, user.id, user.id]);
  } catch (err) {
    await files.deleteIfUnreferenced(g.id);
    throw err;
  }
  return id;
}

async function rename(id, body, user) {
  await getOr404(id);
  const name = text(body.name);
  const errors = name ? lengthErrors({ name }, { name: 255 }) : { name: 'Bitte einen Namen angeben.' };
  if (Object.keys(errors).length) throw new ValidationError(errors);
  await db.query('UPDATE floor_plans SET name = ?, updated_by_user_id = ? WHERE id = ?', [name, user.id, id]);
}

/** Bild austauschen, Flächen bleiben. → true, wenn sich der Ausschnitt geändert hat (Flächen bitte prüfen) */
async function replaceImage(id, file, user) {
  const plan = await getOr404(id);
  const g = await files.createGraphic(uploadOf(file), user.id);
  await db.query('UPDATE floor_plans SET file_id = ?, view_x = ?, view_y = ?, view_width = ?, view_height = ?, updated_by_user_id = ? WHERE id = ?',
    [g.id, ...g.viewBox, user.id, id]);
  await files.deleteIfUnreferenced(plan.file_id);
  return viewBox(plan).some((v, i) => Math.abs(v - g.viewBox[i]) > 0.01);
}

/** Plan samt Flächen löschen; die Orte bleiben */
async function remove(id) {
  const plan = await getOr404(id);
  await db.query('DELETE FROM floor_plans WHERE id = ?', [id]);
  await files.deleteIfUnreferenced(plan.file_id);
}

/* ---------- Flächen ---------- */

const PATH_RE = /^\s*[Mm][MmLlHhVvCcSsQqTtAaZz0-9eE+\-.,\s]*$/;
const MAX_PATH = 200000;

function readShape(body) {
  const path = String(body.path || '').trim();
  if (!PATH_RE.test(path) || path.length > MAX_PATH) throw new ValidationError({ path: 'Diese Form lässt sich nicht übernehmen.' });
  let matrix = null;
  if (text(body.matrix)) {
    const m = String(body.matrix).trim().split(/[\s,]+/).map(Number);
    if (m.length !== 6 || !m.every(Number.isFinite)) throw new ValidationError({ path: 'Diese Form lässt sich nicht übernehmen.' });
    matrix = m.map((n) => Number(n.toFixed(6))).join(' ');
  }
  return { path, matrix };
}

/** Ort der Fläche: vorhandener, oder mit new_name ein neuer Ort (Regeln und Vererbung wie im Formular der Orte) */
async function locationFor(body, plan, user) {
  if (body.location_id === 'new') {
    return locations.create({ name: body.new_name, type_id: body.new_type_id, parent_id: body.new_parent_id || plan.location_id, capacity: body.new_capacity }, user);
  }
  const node = (await locations.loadTree()).byId.get(text(body.location_id));
  if (!node || node.is_online) throw new ValidationError({ location_id: 'Bitte einen Ort wählen.' });
  return node.id;
}

const touch = (id, user) => db.query('UPDATE floor_plans SET updated_by_user_id = ?, updated_at = NOW(3) WHERE id = ?', [user.id, id]);

async function addArea(planId, body, user) {
  const plan = await getOr404(planId);
  const shape = readShape(body); // zuerst prüfen, damit bei Fehlern kein Ort entsteht
  const locationId = await locationFor(body, plan, user);
  const id = crypto.randomUUID();
  await db.query('INSERT INTO floor_plan_areas (id, plan_id, location_id, path, matrix, unit_area, unit_length, unit_width) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [id, planId, locationId, shape.path, shape.matrix, ...measures.columns(shape)]);
  await touch(planId, user);
  return id;
}

/** Form und/oder Ort einer Fläche ändern */
async function updateArea(planId, areaId, body, user) {
  const plan = await getOr404(planId);
  const [[area]] = await db.query('SELECT * FROM floor_plan_areas WHERE id = ? AND plan_id = ?', [areaId, planId]);
  if (!area) throw new HttpError(404, 'Fläche nicht gefunden');
  const shape = body.path ? readShape(body) : area;
  const locationId = body.location_id ? await locationFor(body, plan, user) : area.location_id;
  await db.query('UPDATE floor_plan_areas SET location_id = ?, path = ?, matrix = ?, unit_area = ?, unit_length = ?, unit_width = ? WHERE id = ?', [locationId, shape.path, shape.matrix, ...measures.columns(shape), areaId]);
  await touch(planId, user);
  return areaId;
}

async function removeArea(planId, areaId, user) {
  await getOr404(planId);
  await db.query('DELETE FROM floor_plan_areas WHERE id = ? AND plan_id = ?', [areaId, planId]);
  await touch(planId, user);
}

/* ---------- Daten für Ansicht und Editor ---------- */

/** Plan mit Flächen und allen Orten, die darauf vorkommen können (der Ort des Plans samt Unterorten) */
async function load(id) {
  const plans = await list();
  const plan = plans.find((p) => p.id === id);
  if (!plan) throw new HttpError(404, 'Raumplan nicht gefunden');
  const tree = await locations.loadTree();
  const node = tree.byId.get(plan.location_id);
  const [rows] = await db.query('SELECT id, location_id, path, matrix FROM floor_plan_areas WHERE plan_id = ? ORDER BY created_at', [id]);
  const inside = new Set([node.id, ...locations.descendantIds(node)]);
  const marked = new Set(rows.map((r) => r.location_id));
  const planOf = (locationId) => plans.find((p) => p.location_id === locationId && p.id !== id);
  const info = (n) => {
    const own = planOf(n.id);
    const from = n.depth - node.depth;
    return {
      id: n.id, name: n.name, type: n.type_label, capacity: n.capacity, size: n.size, active: !!n.is_active, depth: Math.max(0, from),
      path: n.path.slice(node.depth + 1).join(' · ') || n.name,
      badge: n.effective.badge.value, plan: own ? { id: own.id, name: own.name } : null,
    };
  };
  // Eine Ebene höher: nächster Ort darüber mit eigenem Plan
  let up = null;
  for (const a of node.ancestors.slice().reverse()) { up = up || planOf(a.id) || null; }
  return {
    plan: { id: plan.id, name: plan.name, viewBox: viewBox(plan), svg: plan.mime_type === 'image/svg+xml', version: plan.file_id },
    node, up,
    siblings: plans.filter((p) => p.location_id === node.id && p.id !== id),
    areas: rows.filter((r) => tree.byId.has(r.location_id)).map((r) => ({ id: r.id, location_id: r.location_id, path: r.path, matrix: r.matrix })),
    scale: await measures.forPlan(id, tree),
    // Auch Orte zeigen, die eingezeichnet sind, inzwischen aber woanders liegen
    access: await links.forPlan(tree, node, new Set([...marked].filter((x) => tree.byId.has(x)))),
    locations: tree.flat.filter((n) => !n.is_online && (marked.has(n.id) || (inside.has(n.id) && n.is_active))).map(info),
  };
}

/** Nur was der Browser braucht */
const clientData = (d) => ({ plan: d.plan, areas: d.areas, locations: d.locations, access: d.access, scale: d.scale, home: d.node.id });

/* ---------- Formular eines Orts ---------- */

/** Abschnitt „Raumpläne“ am Ort: eigene Pläne und Pläne, auf denen er eingezeichnet ist */
const makeExtension = (isEnabled) => ({
  name: 'floor_plans',
  isEnabled,
  formView: 'floor-plans/_location',
  async form(entity) {
    if (!entity || !entity.id) return { id: null };
    const [on] = await db.query('SELECT DISTINCT p.id, p.name FROM floor_plan_areas a JOIN floor_plans p ON p.id = a.plan_id WHERE a.location_id = ? ORDER BY p.name', [entity.id]);
    return { id: entity.id, online: !!entity.is_online, own: (await list()).filter((p) => p.location_id === entity.id), on };
  },
});

module.exports = { list, getOr404, create, rename, replaceImage, remove, addArea, updateArea, removeArea, load, clientData, makeExtension };
