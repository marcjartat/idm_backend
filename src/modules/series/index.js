const path = require('path');
const modules = require('../../lib/modules');
const routes = require('./series.routes');
const { makeExtension } = require('./series.service');

// Optionales Modul: Reihen gleichartiger Veranstaltungen (z. B. mehrere Ausgaben einer Schulung mit
// eigenem Inhalt). Wiederholungen derselben Veranstaltung sind dagegen einfach weitere Termine.
module.exports = {
  name: 'series',
  label: 'Reihen',
  description: 'Gleichartige Veranstaltungen zu einer Reihe verbinden, z. B. für „Weitere Veranstaltungen dieser Reihe“. Filterbar in der API.',
  optional: true,
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    require('../../lib/access').registerArea({ key: 'series', label: 'Reihen', prefixes: ['/admin/series'], module: 'series' });
    const events = modules.all().find((m) => m.name === 'events');
    events.extend(makeExtension(() => modules.isEnabled('series')));
    app.use('/admin/series', modules.gate('series', routes.admin));
    app.use('/api/series', modules.gate('series', routes.api));
    app.locals.nav.push({ href: '/admin/series', label: 'Reihen', order: 11, group: 'content', module: 'series' });
  },
};
