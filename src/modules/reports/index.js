const path = require('path');
const modules = require('../../lib/modules');
const routes = require('./reports.routes');

// Optionales Modul: Berichte. Die Berichte selbst bringen andere Module mit (lib/reports: registerReport,
// registerColumns), z. B. Auslastung und Teilnehmende (Buchungen), Tagesliste für Essen und Übernachtung
// (Buchungsfragen), Anwesenheit (Check-in). Filter je Bericht, gespeicherte Ansichten, Export als Excel und CSV, Druck.
module.exports = {
  name: 'reports',
  label: 'Berichte',
  description: 'Auswertungen wie Auslastung, Teilnehmende, Essen und Übernachtung, Anwesenheit; Filter je Termin oder Tag, Export als Excel und CSV.',
  optional: true,
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    require('../../lib/access').registerArea({ key: 'reports', label: 'Berichte', prefixes: ['/admin/reports'], module: 'reports', hint: 'Bearbeiten: Ansichten speichern und löschen' });
    app.use('/admin/reports', modules.gate('reports', routes.admin));
    app.locals.nav.push({ href: '/admin/reports', label: 'Berichte', order: 30, group: 'views', module: 'reports' });
  },
};
