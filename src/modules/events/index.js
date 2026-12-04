const path = require('path');
const files = require('../files');
const routes = require('./events.routes');

module.exports = {
  name: 'events',
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    // Damit das Dateimodul weiß, dass event_images auf Dateien verweist
    files.registerReference('event_images', 'file_id');
    app.use('/admin/events', routes.admin);
    app.use('/veranstaltungen', routes.pub);
    app.use('/api/events', routes.api);
  },
};
