// Teilnehmerseite je Termin: Personen mit Spalten der Module, Summen je Auswahl, Bereiche anderer Module
// (z. B. Check-in, lib/participants) und Listenvorlagen als Excel-Export.
const express = require('express');
const db = require('../../db/pool');
const config = require('../../config');
const reports = require('../../lib/reports');
const time = require('../../lib/time');
const participantPage = require('../../lib/participants');
const { asyncHandler, HttpError } = require('../../lib/errors');
const { participantRows, BASE_COLUMNS } = require('./booking-reports');
const lists = require('./participant-lists');
const repo = require('./bookings.repository');

const admin = express.Router();
const ID_RE = /^[0-9a-f-]{36}$/i;

/* ---------- Übersicht der Termine ---------- */

admin.get('/', asyncHandler(async (req, res) => {
  const past = req.query.past === '1';
  const [list] = await db.query(
    `SELECT o.id, e.title, DATE_FORMAT(o.first_date, '%Y-%m-%d') AS first_date, DATE_FORMAT(o.last_date, '%Y-%m-%d') AS last_date, o.capacity,
            SUM(CASE WHEN b.status = 'confirmed' THEN b.quantity ELSE 0 END) AS confirmed,
            SUM(CASE WHEN b.status IN ('received', 'requested', 'pending') THEN b.quantity ELSE 0 END) AS open,
            SUM(CASE WHEN b.status = 'waitlisted' THEN b.quantity ELSE 0 END) AS waitlisted
       FROM event_occurrences o JOIN events e ON e.id = o.event_id
       JOIN bookings b ON b.occurrence_id = o.id AND b.status IN ('confirmed', 'received', 'requested', 'pending', 'waitlisted')
      WHERE ${past ? 'COALESCE(o.last_date, o.first_date) < CURDATE()' : 'COALESCE(o.last_date, o.first_date) >= CURDATE() - INTERVAL 7 DAY'}
      GROUP BY o.id, e.title, o.first_date, o.last_date, o.capacity
      ORDER BY o.first_date ${past ? 'DESC' : 'ASC'}, e.title LIMIT 300`);
  res.render('participants/index', { title: 'Teilnehmer', list, past, lists: await lists.all() });
}));

/* ---------- Listenvorlagen ---------- */

const NOTICES = { saved: 'Vorlage gespeichert.', deleted: 'Vorlage gelöscht.' };

admin.get('/lists', asyncHandler(async (req, res) => {
  const cat = await lists.catalog();
  res.render('participants/lists', {
    title: 'Listenvorlagen', lists: await lists.all(), cat, describeFilter: lists.describeFilter, notice: NOTICES[req.query.notice] || null,
  });
}));

async function renderForm(res, list, values, errors = {}) {
  const cat = await lists.catalog();
  res.status(Object.keys(errors).length ? 422 : 200).render('participants/list_form', {
    title: list ? `Vorlage: ${list.name}` : 'Neue Listenvorlage', list, v: values, errors, cat, OPS: lists.OPS, WITH_VALUE: lists.WITH_VALUE, MAX: lists.MAX_FILTERS,
  });
}

const blank = { name: '', all_columns: false, column_keys: ['last_name', 'first_name', 'company'], row_filters: [], sort_key: null, sort_order: 0 };

admin.get('/lists/new', asyncHandler(async (req, res) => renderForm(res, null, blank)));

admin.get('/lists/:id', asyncHandler(async (req, res) => {
  const list = await lists.find(req.params.id);
  if (!list) throw new HttpError(404, 'Vorlage nicht gefunden');
  return renderForm(res, list, list);
}));

admin.post(['/lists', '/lists/:id'], asyncHandler(async (req, res) => {
  const list = req.params.id ? await lists.find(req.params.id) : null;
  if (req.params.id && !list) throw new HttpError(404, 'Vorlage nicht gefunden');
  const { values, errors } = lists.readInput(req.body, await lists.catalog());
  if (Object.keys(errors).length) return renderForm(res, list, values, errors);
  await lists.save(list && list.id, values);
  res.redirect(303, '/admin/participants/lists?notice=saved');
}));

admin.post('/lists/:id/delete', asyncHandler(async (req, res) => {
  await lists.remove(req.params.id);
  res.redirect(303, '/admin/participants/lists?notice=deleted');
}));

/* ---------- Termin ---------- */

/** Personen eines Termins mit allen Spalten → { o, status, rows, columns } */
async function load(id, q) {
  if (!ID_RE.test(id)) throw new HttpError(404, 'Termin nicht gefunden');
  const [o] = await reports.occurrences({ occurrence: id });
  if (!o) throw new HttpError(404, 'Termin nicht gefunden');
  const status = reports.STATUS_SETS[q.status] ? q.status : 'confirmed';
  const rows = await participantRows([o], { statusList: reports.STATUS_SETS[status].list });
  const ctx = { tz: config.timezone, today: time.todayIn(config.timezone), extendRows: reports.extendRows };
  const columns = BASE_COLUMNS.filter((c) => !['title', 'first_date', 'message'].includes(c.key));
  columns.push(...await reports.extendRows('participant', rows, ctx));
  columns.push(BASE_COLUMNS.find((c) => c.key === 'message'));
  return { o, status, rows, columns };
}

/** Je Spalte mit summary: Personen je Wert → [{ label, values: [{ value, n }] }] */
function summaries(columns, rows) {
  return columns.filter((c) => c.summary).map((c) => {
    const n = new Map();
    for (const r of rows) {
      const v = reports.text(r[c.key], c.type) || 'ohne Angabe';
      n.set(v, (n.get(v) || 0) + r.persons);
    }
    const values = [...n.entries()].map(([value, count]) => ({ value, n: count }))
      .sort((a, b) => (a.value === 'ohne Angabe') - (b.value === 'ohne Angabe') || b.n - a.n || a.value.localeCompare(b.value, 'de'));
    return { label: c.label, values };
  }).filter((s) => s.values.length);
}

/** Dateiname: einfache Zeichen */
const fileName = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

admin.get('/:id', asyncHandler(async (req, res) => {
  const { o, status, rows, columns } = await load(req.params.id, req.query);
  const all = await lists.all();
  const u = new URL(req.originalUrl, 'http://x');
  u.searchParams.delete('notice');
  u.searchParams.delete('error');
  const back = u.pathname + u.search;
  const panels = await participantPage.load(o, rows, { user: req.user, query: req.query, back });
  const hidden = new Set(panels.flatMap((p) => (p.cell ? p.hideColumns : [])));
  // Bildschirm: gewählte Vorlage oder Name, Firma, Buchung und die Spalten der Module
  const shown = all.find((l) => l.id === req.query.list) || null;
  let screen;
  if (shown) screen = lists.apply(shown, columns, rows);
  else {
    const base = new Set(BASE_COLUMNS.map((c) => c.key));
    screen = { columns: columns.filter((c) => !base.has(c.key) && !hidden.has(c.key)), rows, nameFirst: true };
  }
  const counts = (await repo.seatCounts([o.id]))[o.id];
  const notice = panels.map((p) => (p.notices || {})[req.query.notice]).find(Boolean) || null;
  const error = req.query.error ? String(req.query.error).slice(0, 300) : null;
  res.render('participants/occurrence', {
    title: `Teilnehmer: ${o.title}`, o, status, statusSets: reports.STATUS_SETS, rows, screen, shown, lists: all, panels, back,
    summaries: summaries(columns, rows), persons: rows.reduce((n, r) => n + r.persons, 0), counts, text: reports.text,
    query: req.query, notice, error, shownFilters: shown ? shown.row_filters.map((x) => lists.describeFilter(x, columns)) : [],
  });
}));

admin.get('/:id/lists/:listId.xlsx', asyncHandler(async (req, res) => {
  const list = await lists.find(req.params.listId);
  if (!list) throw new HttpError(404, 'Vorlage nicht gefunden');
  const { o, status, rows, columns } = await load(req.params.id, req.query);
  const r = lists.apply(list, columns, rows);
  const persons = r.rows.reduce((n, x) => n + x.persons, 0);
  const result = {
    tables: [{ name: list.name.slice(0, 31), columns: r.columns, rows: r.rows, totals: r.rows.length && r.columns.length ? { [r.columns[0].key]: `${persons} Person(en)` } : null }],
    describe: `${o.title} · ${time.formatDateRange(o.first_date, o.last_date)}${o.locations ? ` · ${o.locations}` : ''} · Buchungen: ${reports.STATUS_SETS[status].label}`,
  };
  res.type(require('../../lib/xlsx').CONTENT_TYPE)
    .set('Content-Disposition', `attachment; filename="${fileName(`${list.name}-${o.title}`)}-${o.first_date}.xlsx"`);
  res.send(reports.xlsx(result, list.name));
}));

module.exports = { admin };
