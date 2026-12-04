const path = require('path');
const modules = require('../../lib/modules');
const targets = require('./targets');
const routes = require('./fields.routes');
const { makeExtension } = require('./fields.service');

// Optionales Modul: zusätzliche Inhaltsfelder für beliebige Entitäten (z. B. Zielgruppe bei
// Veranstaltungen). Felder werden einmal pro Instanz und Entität festgelegt. Welche Entitäten
// mitmachen, geben deren Module über fieldTarget an (siehe targets.js).
module.exports = {
  name: 'custom-fields',
  label: 'Inhaltsfelder',
  description: 'Zusätzliche Felder für Veranstaltungen und andere Entitäten, z. B. Zielgruppe oder Voraussetzungen.',
  optional: true,
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    for (const target of targets.collect()) {
      // Aus, wenn dieses Modul oder das Zielmodul ausgeschaltet ist. Werte bleiben gespeichert.
      const isEnabled = () => modules.isEnabled('custom-fields') && modules.isEnabled(target.module);
      target.extend(makeExtension(target, isEnabled));
    }
    app.use('/admin/fields', modules.gate('custom-fields', routes.admin));
    app.locals.nav.push({ href: '/admin/fields', label: 'Inhaltsfelder', order: 20, module: 'custom-fields' });
  },
};
