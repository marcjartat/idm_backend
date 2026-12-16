const express = require('express');
const service = require('./checkin.service');
const { asyncHandler, ValidationError } = require('../../lib/errors');

const admin = express.Router();

const NOTICES = { checked: 'Eingecheckt.', undone: 'Check-in zurückgenommen.' };

admin.get('/', asyncHandler(async (req, res) => {
  res.render('checkin/index', { title: 'Check-in', list: await service.occurrences() });
}));

admin.get('/occurrences/:id', asyncHandler(async (req, res) => {
  const a = await service.attendance(req.params.id);
  if (req.query.format === 'csv') {
    res.type('text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="Anwesenheit-${a.occurrence.first_date}.csv"`);
    return res.send(service.csv(a));
  }
  res.render('checkin/occurrence', {
    title: `Anwesenheit: ${a.occurrence.title}`, a, notice: NOTICES[req.query.notice] || null, error: req.query.error || null,
  });
}));

admin.post('/occurrences/:id/codes/:codeId', asyncHandler(async (req, res) => {
  const back = `/admin/checkin/occurrences/${req.params.id}`;
  try {
    await service.checkInManually(req.params.id, req.params.codeId, String(req.body.day || ''), req.user);
  } catch (err) {
    if (err instanceof ValidationError) return res.redirect(303, `${back}?error=${encodeURIComponent(Object.values(err.errors)[0])}`);
    throw err;
  }
  res.redirect(303, `${back}?notice=checked#c-${req.params.codeId}`);
}));

admin.post('/occurrences/:id/scans/:scanId/undo', asyncHandler(async (req, res) => {
  await service.undo(req.params.scanId, req.user);
  res.redirect(303, `/admin/checkin/occurrences/${req.params.id}?notice=undone`);
}));

module.exports = { admin };
