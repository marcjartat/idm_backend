// Pläne für „Räume anfragen“ auf der Webseite: aus dem Modul Raumpläne alle Pläne mit eingezeichneten anfragbaren Räumen (anklickbar)
// und Planbilder, die direkt am Ort hinterlegt sind (nur zur Orientierung). Je Ort geht der Raumplan dem Planbild vor.
// Ist das Modul Raumpläne aus, zählen nur die Planbilder.
const db = require('../../db/pool');
const files = require('../files');
const i18n = require('../../lib/i18n');
const modules = require('../../lib/modules');
const locations = require('../locations/locations.service');
const requests = require('./requests.service');
const { HttpError, ValidationError } = require('../../lib/errors');

const image = async (locationId) => (await db.query('SELECT * FROM room_plan_images WHERE location_id = ?', [locationId]))[0][0] || null;

async function placeOr404(id) {
  const node = (await locations.loadTree()).byId.get(id);
  if (!node || node.is_online) throw new HttpError(404, 'Ort nicht gefunden');
  return node;
}

/** Alles, was gerade öffentlich ist, in der Reihenfolge der Orte. room_ids: Räume und Kombinationen, für die der Plan gilt:
 * beim Raumplan die eingezeichneten und der Ort des Plans selbst, beim Planbild der Ort und alles darunter */
async function visible(lang) {
  const [targets, tree, [images]] = await Promise.all([requests.targets(lang), locations.loadTree(lang), db.query('SELECT * FROM room_plan_images')]);
  const roomIds = new Set(targets.flatMap((t) => t.ids));
  const covering = (ids) => targets.filter((t) => t.ids.some((id) => ids.has(id))).map((t) => t.id);
  const plans = modules.isEnabled('floor-plans') ? await modules.all().find((m) => m.name === 'floor-plans').publicPlans(roomIds, lang) : [];
  const planned = new Set(plans.map((p) => p.location_id));
  const own = images.filter((r) => !planned.has(r.location_id) && tree.byId.has(r.location_id)).map((r) => ({ r, node: tree.byId.get(r.location_id) }))
    .filter(({ node }) => node.is_active && locations.holdsAny(node, roomIds))
    .map(({ r, node }) => ({ id: r.location_id, location_id: r.location_id, file_id: r.file_id, name: node.name, view_box: [r.view_x, r.view_y, r.view_width, r.view_height], areas: [] }));
  const order = new Map(tree.flat.map((n, i) => [n.id, i]));
  for (const p of plans) p.room_ids = covering(new Set([p.location_id, ...p.areas.map((a) => a.location_id)]));
  for (const p of own) p.room_ids = covering(new Set([p.id, ...locations.descendantIds(tree.byId.get(p.id))]));
  return [...plans, ...own].sort((a, b) => order.get(a.location_id) - order.get(b.location_id));
}

const toApi = (p, lang) => ({
  id: p.id, name: p.name, alt: i18n.t(lang, 'room.plan_alt', { name: p.name }), hint: p.areas.length ? i18n.t(lang, 'room.plan_hint') : null,
  image_url: `/api/room-plans/${p.id}/image?v=${p.file_id}`, view_box: p.view_box, areas: p.areas, room_ids: p.room_ids,
});

/** Bild eines Plans, der gerade öffentlich ist; sonst 404 */
async function sendPublic(res, id) {
  const p = (await visible(i18n.MAIN)).find((x) => x.id === id);
  if (!p) throw new HttpError(404, 'Raumplan nicht gefunden');
  await files.sendGraphic(res, p.file_id, { maxAge: 3600 });
}

/* ---------- Planbild am Ort ---------- */

async function saveImage(locationId, file, user) {
  await placeOr404(locationId);
  if (!file) throw new ValidationError({ upload: 'Bitte eine Datei wählen.' });
  const old = await image(locationId);
  const g = await files.createGraphic(file, user.id);
  await db.query(
    `INSERT INTO room_plan_images (location_id, file_id, view_x, view_y, view_width, view_height, updated_by_user_id) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE file_id = VALUES(file_id), view_x = VALUES(view_x), view_y = VALUES(view_y), view_width = VALUES(view_width), view_height = VALUES(view_height), updated_by_user_id = VALUES(updated_by_user_id)`,
    [locationId, g.id, ...g.viewBox, user.id]);
  if (old) await files.deleteIfUnreferenced(old.file_id);
}

async function removeImage(locationId) {
  const old = await image(locationId);
  if (!old) throw new HttpError(404, 'Planbild nicht gefunden');
  await db.query('DELETE FROM room_plan_images WHERE location_id = ?', [locationId]);
  await files.deleteIfUnreferenced(old.file_id);
}

/** Was die Webseite zu diesem Ort zeigt → { image, plan (Raumplan, geht vor), visible } */
async function stateOf(locationId) {
  const [img, all] = await Promise.all([image(locationId), visible(i18n.MAIN)]);
  const shown = all.filter((p) => p.location_id === locationId);
  return { image: img, plan: shown.find((p) => p.id !== locationId) || null, visible: shown.some((p) => p.id === locationId) };
}

/** Abschnitt im Formular eines Orts */
const extension = {
  name: 'room_plan_image',
  isEnabled: () => modules.isEnabled('room-booking'),
  formView: 'room-booking/_plan_image',
  form: async (entity) => (entity && entity.id && !entity.is_online ? { id: entity.id, ...(await stateOf(entity.id)) } : { id: null }),
};

module.exports = { visible, toApi, sendPublic, image, placeOr404, saveImage, removeImage, stateOf, extension };
