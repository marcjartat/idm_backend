const path = require('path');
const files = require('../files');
const routes = require('./events.routes');
const extensions = require('./extensions');

module.exports = {
  name: 'events',
  label: 'Veranstaltungen',
  description: 'Veranstaltungen mit Bildern, öffentlicher Ansicht und API.',
  viewsDir: path.join(__dirname, 'views'),
  /** Für optionale Module, die Veranstaltungen erweitern (siehe extensions.js). */
  extend: extensions.extend,
  /** Ziel für Inhaltsfelder (Modul custom-fields). Termine erben die Werte. */
  fieldTarget: {
    type: 'event',
    label: 'Veranstaltungen',
    singular: 'Veranstaltung',
    table: 'event_field_values',
    fk: 'event_id',
    children: { label: 'Termine' },
  },
  /** Ziel für Kategorien (Modul categories). Termine übernehmen die Kategorien. */
  categoryTarget: {
    type: 'event',
    label: 'Veranstaltungen',
    singular: 'Veranstaltung',
    table: 'event_categories',
    fk: 'event_id',
    children: { label: 'Termine' },
  },
  register(app) {
    // Damit das Dateimodul weiß, dass event_images auf Dateien verweist
    files.registerReference('event_images', 'file_id');
    app.use('/admin/events', routes.admin);
    app.use('/veranstaltungen', routes.pub);
    app.use('/api/events', routes.api);
    app.locals.nav.push(
      { href: '/admin/events', label: 'Verwaltung', order: 10 },
      { href: '/veranstaltungen', label: 'Öffentliche Ansicht', order: 80 },
      { href: '/api/events', label: 'API', order: 90 },
    );
  },
};
