const path = require('path');
const modules = require('../../lib/modules');
const routes = require('./widgets.routes');
const service = require('./widgets.service');

// Optionales Modul: öffentliche Ansichten als Widget in fremden Webseiten (Rahmen, iframe).
// Eine Zeile Skript auf der fremden Seite setzt den Rahmen ein und passt seine Höhe an (widget-host.js).
// Die Seiten selbst sind die normalen öffentlichen Seiten im Einbett-Modus (?embed=<Erscheinungsbild>).
// Muss vor den Modulen mit öffentlichen Seiten registriert werden, damit der Einbett-Modus davor greift.
module.exports = {
  name: 'widgets',
  label: 'Widgets',
  description: 'Veranstaltungen, Termine und Buchung auf fremden Webseiten einbauen, mit eigenen Erscheinungsbildern.',
  optional: true,
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    require('../../lib/access').registerArea({ key: 'widgets', label: 'Widgets (Erscheinungsbilder, Einbau)', prefixes: ['/admin/widgets'], module: 'widgets' });
    modules.onLoad(() => service.loadCache());
    // Einleitung der Liste für die öffentliche Liste und GET /api/config
    require('../../lib/public-config').register(async (lang) => (modules.isEnabled('widgets') ? { texts: { list_intro: await service.listIntro(lang) } } : {}));
    app.use((req, res, next) => (modules.isEnabled('widgets') ? routes.embedMode(req, res, next) : next()));
    app.use((req, res, next) => (modules.isEnabled('widgets') ? routes.returnFromProvider(req, res, next) : next()));
    require('../../lib/jobs').register('widget-returns', 60 * 60 * 1000, service.purgeReturns);
    app.use('/', modules.gate('widgets', routes.pub));
    app.use('/admin/widgets', modules.gate('widgets', routes.admin));
    app.locals.nav.push({ href: '/admin/widgets', label: 'Widgets', order: 75, group: 'settings', module: 'widgets' });
  },
};
