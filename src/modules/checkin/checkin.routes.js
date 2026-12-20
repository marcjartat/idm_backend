const express = require('express');
const service = require('./checkin.service');
const { asyncHandler, ValidationError, HttpError } = require('../../lib/errors');

const admin = express.Router();

const NOTICES = { checked: 'Eingecheckt.', undone: 'Check-in zurückgenommen.', closed: 'Check-in abgeschlossen.', reopened: 'Check-in wieder geöffnet.' };

/** Rückweg nach dem Speichern: Anwesenheitsseite oder Teilnehmerseite des Termins (aus dem Formular) */
function backTo(req, notice, error) {
  const own = `/admin/checkin/occurrences/${req.params.id}`;
  const b = String(req.body.back || '');
  const ok = /^\/admin\/participants\/[0-9a-f-]{36}(\?[\w\-=&%.]*)?$/i.test(b) && b.startsWith(`/admin/participants/${req.params.id}`);
  const url = new URL(ok ? b : own, 'http://x');
  url.searchParams.delete('notice');
  url.searchParams.delete('error');
  if (error) url.searchParams.set('error', error);
  else if (notice) url.searchParams.set('notice', notice);
  return url.pathname + url.search;
}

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

/** Fehler aus der Prüfung als Hinweis zurück, statt Fehlerseite */
const guarded = (fn, notice) => asyncHandler(async (req, res) => {
  try {
    await fn(req);
  } catch (err) {
    if (err instanceof ValidationError) return res.redirect(303, backTo(req, null, Object.values(err.errors)[0]));
    throw err;
  }
  res.redirect(303, backTo(req, notice) + (req.params.codeId ? `#c-${req.params.codeId}` : ''));
});

admin.post('/occurrences/:id/codes/:codeId', guarded((req) => service.checkInManually(req.params.id, req.params.codeId, String(req.body.day || ''), req.user), 'checked'));

admin.post('/occurrences/:id/scans/:scanId/undo', guarded((req) => service.undo(req.params.scanId, req.user), 'undone'));

admin.post('/occurrences/:id/close', guarded((req) => service.close(req.params.id, req.user), 'closed'));

admin.post('/occurrences/:id/reopen', guarded(async (req) => {
  if (!req.user.is_admin) throw new HttpError(403, 'Nur Admins können einen abgeschlossenen Check-in wieder öffnen.');
  await service.reopen(req.params.id);
}, 'reopened'));

module.exports = { admin, NOTICES };
