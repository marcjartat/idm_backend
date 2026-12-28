// Ausmessen: Eine bekannte Länge oder Fläche je Plan ergibt, wie viele Meter eine Einheit des Plans ist, und damit die Maße aller Räume darauf.
// Mehrere Angaben werden gemittelt; ihre Abweichung zeigt, ob der Plan maßstäblich ist.
const crypto = require('crypto');
const db = require('../../db/pool');
const geometry = require('./geometry');
const dimensions = require('../locations/dimensions');
const { decimal } = require('../../lib/input');
const { HttpError, ValidationError } = require('../../lib/errors');

const UNEVEN = 0.03; // ab dieser Abweichung vom Mittel ein Hinweis

/** Spalten für floor_plan_areas; 0 = Form ohne messbare Fläche */
const columns = (shape) => { const m = geometry.measure(shape.path, shape.matrix); return [m ? m.area : 0, m ? m.length : 0, m ? m.width : 0]; };

/** Flächen aus der Zeit vor dem Ausmessen nachrechnen */
async function fill() {
  const [rows] = await db.query('SELECT id, path, matrix FROM floor_plan_areas WHERE unit_area IS NULL');
  for (const r of rows) await db.query('UPDATE floor_plan_areas SET unit_area = ?, unit_length = ?, unit_width = ? WHERE id = ?', [...columns(r), r.id]);
}

/** → { areas: Map plan → Map Ort → [Flächen], measures: Map plan → [Angaben] } */
async function loadAll(planId = null) {
  await fill();
  const where = planId ? 'WHERE plan_id = ?' : '';
  const params = planId ? [planId] : [];
  const [[areas], [measures]] = await Promise.all([
    db.query(`SELECT plan_id, location_id, unit_area, unit_length, unit_width FROM floor_plan_areas ${where}`, params),
    db.query(`SELECT * FROM floor_plan_measures ${where} ORDER BY created_at`, params)]);
  const byPlan = new Map();
  const plan = (id) => { if (!byPlan.has(id)) byPlan.set(id, { areas: new Map(), measures: [] }); return byPlan.get(id); };
  for (const a of areas) { const m = plan(a.plan_id).areas; m.set(a.location_id, [...(m.get(a.location_id) || []), a]); }
  for (const m of measures) plan(m.plan_id).measures.push(m);
  return byPlan;
}

const unitArea = (list) => (list || []).reduce((s, a) => s + a.unit_area, 0);

/** Meter je Einheit aus einer Angabe; null, wenn der Raum nicht mehr eingezeichnet ist */
function scaleOf(m, areas) {
  if (!m.location_id) return m.value / Math.hypot(m.x2 - m.x1, m.y2 - m.y1);
  const u = unitArea(areas.get(m.location_id));
  return u ? Math.sqrt(m.value / u) : null;
}

function planScale({ areas, measures }) {
  const list = measures.map((m) => scaleOf(m, areas)).filter(Boolean);
  return list.length ? list.reduce((s, x) => s + x, 0) / list.length : null;
}

/** Berechnete Maße aller Räume auf ausgemessenen Plänen: Map Ort → { area_sqm, length_m, width_m } */
async function estimates() {
  const out = new Map();
  for (const p of (await loadAll()).values()) {
    const scale = planScale(p);
    if (!scale) continue;
    for (const [id, list] of p.areas) {
      const area = unitArea(list);
      if (!area) continue;
      const one = list.length === 1 ? list[0] : null; // mehrere Teile: nur die Fläche ist sinnvoll
      const est = { area_sqm: area * scale ** 2, length_m: one && one.unit_length * scale, width_m: one && one.unit_width * scale, detail: area };
      // Auf mehreren Plänen eingezeichnet: der Plan, auf dem der Raum größer dargestellt ist, ist genauer
      if (!out.has(id) || out.get(id).detail < area) out.set(id, est);
    }
  }
  return out;
}

/** Für den Editor: { metersPerUnit, uneven, measures: [{ id, text, plan, line, bad }] } */
async function forPlan(planId, tree) {
  const p = (await loadAll(planId)).get(planId) || { areas: new Map(), measures: [] };
  const scale = planScale(p);
  const measures = p.measures.map((m) => {
    const own = scaleOf(m, p.areas);
    const off = own ? scale / own - 1 : null; // Länge laut Mittel gegenüber der Angabe
    const unit = m.location_id ? 'm²' : 'm';
    const result = m.location_id ? m.value * (1 + (off || 0)) ** 2 : m.value * (1 + (off || 0));
    const node = m.location_id && tree.byId.get(m.location_id);
    const n = (x) => dimensions.number(x, unit === 'm' ? 2 : 1);
    return {
      id: m.id, line: m.location_id ? null : [m.x1, m.y1, m.x2, m.y2], text: node ? `${node.name}: ${n(m.value)} m²` : `Strecke: ${n(m.value)} m`,
      note: !own ? 'nicht mehr eingezeichnet, zählt nicht' : p.measures.length > 1 ? `im Plan ${n(result)} ${unit} (${off >= 0 ? '+' : '−'}${dimensions.number(Math.abs(result / m.value - 1) * 100, 1)} %)` : '',
      bad: !own || Math.abs(off) > UNEVEN,
    };
  });
  return { metersPerUnit: scale, uneven: measures.some((m) => m.bad && !m.note.startsWith('nicht')), measures };
}

/** body: { value, location_id } oder { value, x1, y1, x2, y2 } */
async function add(plan, body, user) {
  const area = !!body.location_id;
  const { value, error } = decimal(body.value, { max: area ? 1000000 : 10000 });
  if (error || !value) throw new ValidationError({ value: `Bitte ${area ? 'die Fläche in m², z. B. 120,5' : 'die Länge in Metern, z. B. 12,5'}, angeben.` });
  const v = { id: crypto.randomUUID(), plan_id: plan.id, value, created_by_user_id: user.id };
  if (area) {
    const [[row]] = await db.query('SELECT SUM(unit_area) AS u FROM floor_plan_areas WHERE plan_id = ? AND location_id = ?', [plan.id, String(body.location_id)]);
    if (!row.u) throw new ValidationError({ value: 'Dieser Raum ist nicht eingezeichnet oder hat keine Fläche.' });
    v.location_id = String(body.location_id);
    await db.query('DELETE FROM floor_plan_measures WHERE plan_id = ? AND location_id = ?', [plan.id, v.location_id]); // je Raum eine Angabe
  } else {
    for (const k of ['x1', 'y1', 'x2', 'y2']) { v[k] = Number(body[k]); if (body[k] == null || body[k] === '' || !Number.isFinite(v[k])) throw new ValidationError({ value: 'Bitte zuerst eine Strecke im Plan ziehen.' }); }
    if (Math.hypot(v.x2 - v.x1, v.y2 - v.y1) < plan.view_width / 1000) throw new ValidationError({ value: 'Die Strecke ist zu kurz.' });
  }
  await db.query('INSERT INTO floor_plan_measures SET ?', [v]);
}

async function remove(plan, id) {
  const [r] = await db.query('DELETE FROM floor_plan_measures WHERE id = ? AND plan_id = ?', [id, plan.id]);
  if (!r.affectedRows) throw new HttpError(404, 'Angabe nicht gefunden');
}

module.exports = { columns, estimates, forPlan, add, remove };
