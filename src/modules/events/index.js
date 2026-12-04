const path = require('path');
const files = require('../files');
const routes = require('./events.routes');
const extensions = require('./extensions');

module.exports = {
  name: 'events',
  viewsDir: path.join(__dirname, 'views'),
  /** Für optionale Module, die Veranstaltungen erweitern (siehe extensions.js). */
  extend: extensions.extend,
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
