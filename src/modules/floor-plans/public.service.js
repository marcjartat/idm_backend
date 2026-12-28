// Raumpläne für die Webseite („Räume anfragen“): Pläne, auf denen mindestens ein anfragbarer Raum eingezeichnet ist, und nur dessen Flächen.
const db = require('../../db/pool');
const locations = require('../locations/locations.service');
const plans = require('./plans.service');

/** roomIds: Set der Orte, die man anfragen kann */
async function list(roomIds, lang) {
  if (!roomIds.size) return [];
  const [tree, main, all, [areas]] = await Promise.all([locations.loadTree(lang), locations.loadTree(), plans.list(),
    db.query('SELECT plan_id, location_id, path, matrix FROM floor_plan_areas WHERE location_id IN (?) ORDER BY created_at', [[...roomIds]])]);
  return all.filter((p) => tree.byId.has(p.location_id)).map((p) => ({
    id: p.id, location_id: p.location_id, file_id: p.file_id, view_box: [p.view_x, p.view_y, p.view_width, p.view_height],
    name: p.name === main.byId.get(p.location_id).name ? tree.byId.get(p.location_id).name : p.name, // heißt der Plan wie sein Ort, gilt dessen Übersetzung
    areas: areas.filter((a) => a.plan_id === p.id && tree.byId.has(a.location_id)).map((a) => ({ location_id: a.location_id, name: tree.byId.get(a.location_id).name, path: a.path, matrix: a.matrix })),
  })).filter((p) => p.areas.length);
}

module.exports = { list };
