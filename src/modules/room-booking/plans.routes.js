const express = require('express');
const files = require('../files');
const i18n = require('../../lib/i18n');
const upload = require('../../lib/upload').single('image');
const service = require('./plans.service');
const { asyncHandler, HttpError, ValidationError } = require('../../lib/errors');

/* ---------- API ----------
 * GET /api/room-plans            Pläne für die Webseite; areas nur mit anfragbaren Räumen, matrix: 'a b c d e f' wie in SVG oder null.
 *                                Planbilder vom Ort haben areas: [] und hint: null, ihre id ist die des Orts.
 *                                room_ids: Räume und Kombinationen aus /api/rooms, für die der Plan gilt
 * GET /api/room-plans/:id/image  Bild dazu
 */
const api = express.Router();
api.get('/', asyncHandler(async (req, res) => {
  const lang = i18n.pick(req.lang);
  res.json({ data: (await service.visible(lang)).map((p) => service.toApi(p, lang)) });
}));
api.get('/:id/image', asyncHandler((req, res) => service.sendPublic(res, req.params.id)));

/* ---------- Planbild am Ort ---------- */
const NOTICES = { saved: 'Planbild gespeichert.', deleted: 'Planbild entfernt.' };
const admin = express.Router();

async function render(req, res, { errors = {}, status = 200 } = {}) {
  const node = await service.placeOr404(req.params.id);
  res.status(status).render('room-booking/plan_image', { title: `Planbild: ${node.name}`, node, state: await service.stateOf(node.id), errors, notice: status === 200 ? NOTICES[req.query.notice] || null : null });
}
admin.get('/:id', asyncHandler((req, res) => render(req, res)));
admin.get('/:id/image', asyncHandler(async (req, res) => {
  const img = await service.image(req.params.id);
  if (!img) throw new HttpError(404, 'Planbild nicht gefunden');
  await files.sendGraphic(res, img.file_id);
}));
admin.post('/:id', upload, asyncHandler(async (req, res) => {
  try {
    if (req.uploadError) throw new ValidationError({ upload: req.uploadError });
    await service.saveImage(req.params.id, req.file, req.user);
    res.redirect(303, `/admin/rooms/plan-images/${req.params.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await render(req, res, { errors: err.errors, status: 422 });
  }
}));
admin.post('/:id/delete', asyncHandler(async (req, res) => {
  await service.removeImage(req.params.id);
  res.redirect(303, `/admin/rooms/plan-images/${req.params.id}?notice=deleted`);
}));

module.exports = { api, admin };
