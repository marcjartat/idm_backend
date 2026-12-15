const path = require('path');
const routes = require('./calendar.routes');

// Optionales Modul: Monatskalender der Verwaltung mit allen Terminen (Balken über mehrere Tage),
// Filtern nach Kategorie und Standort, Details mit Belegung und Buchungen. Feiertage aus HOLIDAYS (.env).
// Rechte wie Veranstaltungen und Termine: wer Termine ansehen darf, sieht auch den Kalender.
module.exports = {
  name: 'calendar',
  label: 'Kalender',
  description: 'Monatskalender der Termine für die Verwaltung, mit Belegung, Filtern und Feiertagen.',
  optional: true,
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    require('../../lib/access').addPrefix('events', '/admin/calendar');
    const modules = require('../../lib/modules');
    app.use('/admin/calendar', modules.gate('calendar', routes.admin));
    app.locals.nav.push({ href: '/admin/calendar', label: 'Kalender', order: 12.5, group: 'content', module: 'calendar' });
  },
};
