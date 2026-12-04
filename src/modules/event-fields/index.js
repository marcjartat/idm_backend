const path = require('path');
const events = require('../events');
const routes = require('./fields.routes');
const { extension } = require('./fields.service');

// Optionales Modul: zusätzliche Inhaltsfelder für Veranstaltungen (z. B. Zielgruppe, Voraussetzungen).
// Die Felder werden einmal pro Instanz festgelegt und erscheinen im Formular jeder Veranstaltung.
module.exports = {
  name: 'event-fields',
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    events.extend(extension);
    app.use('/admin/fields', routes.admin);
    app.locals.nav.push({ href: '/admin/fields', label: 'Inhaltsfelder', order: 20 });
  },
};
