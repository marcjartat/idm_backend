const path = require('path');
const modules = require('../../lib/modules');
const files = require('../files');
const locations = require('../locations');
const routes = require('./plans.routes');
const service = require('./plans.service');

// Optionales Modul: Raumpläne. Ein Bild je Ort, darauf Flächen, die auf Orte (z. B. Räume) zeigen.
// Gehört zum Bereich „Orte“ der Rechte. Grundlage für spätere Module (Belegung, Raumbuchung, Sitzpläne).
module.exports = {
  name: 'floor-plans',
  label: 'Raumpläne',
  description: 'Pläne von Standorten, Gebäuden und Stockwerken (SVG oder Bild), in denen Räume eingezeichnet und mit Orten verbunden sind.',
  optional: true,
  viewsDir: path.join(__dirname, 'views'),
  /** Für andere Module: Folgen je Gruppe gemeinsam belegter Orte, siehe links.service */
  effectsFor: (groups) => require('./links.service').effectsFor(groups),
  /** Für „Räume anfragen“ auf der Webseite: Pläne mit eingezeichneten anfragbaren Räumen, siehe public.service */
  publicPlans: (roomIds, lang) => require('./public.service').list(roomIds, lang),
  register(app) {
    require('../../lib/access').addPrefix('locations', '/admin/floor-plans');
    files.registerReference('floor_plans', 'file_id');
    locations.registerReference('floor_plans', 'location_id', 'Raumplan/Raumpläne');
    locations.registerEstimates(async () => (modules.isEnabled('floor-plans') ? require('./measures.service').estimates() : new Map()));
    locations.extend(service.makeExtension(() => modules.isEnabled('floor-plans')));
    app.use('/admin/floor-plans', modules.gate('floor-plans', routes.admin));
    app.locals.nav.push({ href: '/admin/floor-plans', label: 'Raumpläne', order: 15.1, group: 'content', module: 'floor-plans', sub: true });
  },
};
