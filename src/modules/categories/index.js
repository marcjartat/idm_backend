const path = require('path');
const modules = require('../../lib/modules');
const targets = require('./targets');
const routes = require('./categories.routes');
const { makeExtension } = require('./categories.service');

// Optionales Modul: Kategorien mit Farbe, je Entität eine eigene Liste (zuerst Veranstaltungen).
// Ein Eintrag kann mehrere Kategorien haben. Termine erben die Kategorien ihrer Veranstaltung.
// Welche Entitäten mitmachen, geben deren Module über categoryTarget an (siehe src/lib/targets.js).
module.exports = {
  name: 'categories',
  label: 'Kategorien',
  description: 'Kategorien mit Farbe für Veranstaltungen, z. B. Technik oder Vertrieb. Filterbar in der API.',
  optional: true,
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    // Verwaltungsseiten als Bereich für die Rechte (lib/access.js)
    require('../../lib/access').registerArea({ key: 'categories', label: 'Kategorien', prefixes: ['/admin/categories'], module: 'categories' });
    for (const target of targets.collect()) {
      // Aus, wenn dieses Modul oder das Zielmodul ausgeschaltet ist. Zuordnungen bleiben gespeichert.
      const isEnabled = () => modules.isEnabled('categories') && modules.isEnabled(target.module);
      target.extend(makeExtension(target, isEnabled));
    }
    app.use('/admin/categories', modules.gate('categories', routes.admin));
    app.use('/api/categories', modules.gate('categories', routes.api));
    app.locals.nav.push({ href: '/admin/categories', label: 'Kategorien', order: 18, group: 'content', module: 'categories' });
  },
};
