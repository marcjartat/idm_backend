const path = require('path');
const routes = require('./locations.routes');
const service = require('./locations.service');

// Kernmodul: Orte als Baum (Standort > Gebäude > Stockwerk > Raum …) mit pflegbaren Ortsarten.
module.exports = {
  name: 'locations',
  label: 'Orte',
  description: 'Standorte, Gebäude, Räume und Online-Orte als Baum, mit Vererbung von Adresse und Zeitzone.',
  viewsDir: path.join(__dirname, 'views'),
  /** Für optionale Module, die Orte erweitern (z. B. Inhaltsfelder, Raumpläne). */
  extend: service.extensions.extend,
  /** Für Module, die auf Orte verweisen (z. B. Termine): verhindert das Löschen verwendeter Orte. */
  registerReference: service.registerReference,
  /** Ziel für Inhaltsfelder (Modul custom-fields). */
  fieldTarget: {
    type: 'location',
    label: 'Orte',
    singular: 'Ort',
    table: 'location_field_values',
    fk: 'location_id',
  },
  /** Für Module, die Maße berechnen (Raumpläne), siehe dimensions.js */
  registerEstimates: require('./dimensions').registerEstimates,
  register(app) {
    // Verwaltungsseiten als Bereich für die Rechte (lib/access.js)
    require('../../lib/access').registerArea({ key: 'locations', label: 'Orte', prefixes: ['/admin/locations'] });
    app.use('/admin/locations', routes.admin);
    app.use('/api/locations', routes.api);
    app.locals.nav.push({ href: '/admin/locations', label: 'Orte', order: 15, group: 'content' });
  },
};
