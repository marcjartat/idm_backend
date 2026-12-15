const express = require('express');
const service = require('./calendar.service');
const time = require('../../lib/time');
const access = require('../../lib/access');
const eventsRepo = require('../events/events.repository');
const { asyncHandler, HttpError } = require('../../lib/errors');

const admin = express.Router();

admin.get('/', asyncHandler(async (req, res) => {
  const cal = await service.month(req.query);
  // Adresse mit aktuellen Filtern, für Links (Monat wechseln, Termin wählen)
  const link = (over = {}) => {
    const p = { monat: cal.key, kategorie: cal.filter.kategorie, standort: cal.filter.standort, termin: cal.selected ? cal.selected.id : '', ...over };
    const q = new URLSearchParams(Object.entries(p).filter(([, v]) => v)).toString();
    return `/admin/calendar${q ? '?' + q : ''}`;
  };
  res.render('calendar/admin/month', {
    title: `Kalender ${cal.label}`,
    cal, link,
    barLabel: service.barLabel,
    infoLabel: service.infoLabel,
    canCreate: access.can(req.user, 'events', 'write'),
  });
}));

/** Tag angeklickt: Veranstaltung wählen, dann neuer Termin mit diesem Datum */
admin.get('/new', asyncHandler(async (req, res) => {
  const date = time.parseDate(req.query.date);
  if (!date) throw new HttpError(404, 'Datum fehlt');
  const events = (await eventsRepo.list()).filter((e) => e.status !== 'archived')
    .sort((a, b) => (a.status === b.status ? a.title.localeCompare(b.title, 'de') : a.status === 'published' ? -1 : 1));
  res.render('calendar/admin/new', {
    title: `Termin am ${time.formatDate(date, { weekday: true })} anlegen`,
    date, events,
    back: `/admin/calendar?monat=${date.slice(0, 7)}`,
  });
}));

module.exports = { admin };
