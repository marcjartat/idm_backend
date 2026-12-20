const crypto = require('crypto');
const express = require('express');
const db = require('../../db/pool');
const reports = require('../../lib/reports');
const access = require('../../lib/access');
const { asyncHandler, HttpError } = require('../../lib/errors');
const { text } = require('../../lib/input');

const admin = express.Router();

async function views(reportKey = null) {
  const [rows] = await db.query(
    `SELECT v.*, u.name AS user_name FROM report_views v LEFT JOIN users u ON u.id = v.created_by_user_id
      ${reportKey ? 'WHERE v.report_key = ?' : ''} ORDER BY v.name`, reportKey ? [reportKey] : []);
  return rows.filter((v) => reports.get(v.report_key));
}

admin.get('/', asyncHandler(async (req, res) => {
  const list = reports.list();
  res.render('reports/index', {
    title: 'Berichte', list, views: await views(), labels: Object.fromEntries(list.map((r) => [r.key, r.label])),
    notice: req.query.notice === 'deleted' ? 'Ansicht gelöscht.' : null,
  });
}));

/** Dateiname: Bericht und Datum, nur einfache Zeichen */
const fileName = (r, ext) => `${r.label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}-${new Date().toISOString().slice(0, 10)}.${ext}`;

admin.get('/:key', asyncHandler(async (req, res) => {
  const r = reports.get(req.params.key);
  if (!r) throw new HttpError(404, 'Bericht nicht gefunden');
  const f = reports.readFilters(r, req.query);
  const result = await reports.run(r, f);
  if (req.query.format === 'xlsx') {
    res.type(require('../../lib/xlsx').CONTENT_TYPE).set('Content-Disposition', `attachment; filename="${fileName(r, 'xlsx')}"`);
    return res.send(reports.xlsx(result, r.label));
  }
  if (req.query.format === 'csv') {
    res.type('text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="${fileName(r, 'csv')}"`);
    return res.send(reports.csv(result, r.label));
  }
  const query = reports.filterQuery(r, f);
  res.render('reports/report', {
    title: r.label, r, f, result, query, views: await views(r.key), text: reports.text,
    canWrite: access.can(req.user, 'reports', 'write'),
    notice: req.query.notice === 'saved' ? 'Ansicht gespeichert.' : null,
  });
}));

admin.post('/:key/views', asyncHandler(async (req, res) => {
  const r = reports.get(req.params.key);
  if (!r) throw new HttpError(404, 'Bericht nicht gefunden');
  const name = (text(req.body.name) || '').slice(0, 100);
  const query = String(req.body.query || '').slice(0, 2000);
  if (!name) return res.redirect(303, `/admin/reports/${r.key}?${query}`);
  // Nur die Filter des Berichts übernehmen
  const clean = reports.filterQuery(r, reports.readFilters(r, Object.fromEntries(new URLSearchParams(query))), { relative: true });
  await db.query('INSERT INTO report_views (id, report_key, name, query, created_by_user_id) VALUES (?, ?, ?, ?, ?)',
    [crypto.randomUUID(), r.key, name, clean, req.user.id]);
  res.redirect(303, `/admin/reports/${r.key}?${clean}&notice=saved`);
}));

admin.post('/views/:id/delete', asyncHandler(async (req, res) => {
  await db.query('DELETE FROM report_views WHERE id = ?', [req.params.id]);
  res.redirect(303, '/admin/reports?notice=deleted');
}));

module.exports = { admin };
