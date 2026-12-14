const path = require('path');
const routes = require('./salutations.routes');

// Optionales Modul: Anreden (Frau, Herr, …) für Buchende und Teilnehmende, übersetzbar, mit Briefanrede
// für die Mails ({{briefanrede}}). Ob die Anrede Pflicht ist, steht in der Buchungsart der Veranstaltung.
module.exports = {
  name: 'salutations',
  label: 'Anreden',
  description: 'Anrede (z. B. Frau, Herr) beim Buchen abfragen, übersetzbar, mit Briefanrede für die Mails.',
  optional: true,
  requires: ['bookings'],
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    require('../../lib/access').registerArea({ key: 'salutations', label: 'Anreden', prefixes: ['/admin/salutations'], module: 'salutations' });
    const modules = require('../../lib/modules');
    app.use('/admin/salutations', modules.gate('salutations', routes.admin));
    app.locals.nav.push({ href: '/admin/salutations', label: 'Anreden', order: 19, group: 'sales', module: 'salutations' });
  },
};
