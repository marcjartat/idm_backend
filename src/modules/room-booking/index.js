const path = require('path');
const modules = require('../../lib/modules');
const locations = require('../locations');
const events = require('../../lib/events');
const routes = require('./rooms.routes');
const requests = require('./requests.routes');
const plans = require('./plans.routes');
const files = require('../files');

// Optionales Modul: Räume vermieten. Braucht nur die Orte. Ist das Modul „Raumpläne“ an, kommen Hinweise zur Erreichbarkeit dazu.
// Belegung ergibt sich aus Terminen, zugesagten Anfragen und Sperren. Konflikte sind Hinweise und verhindern nichts.
// Freigegebene Räume lassen sich öffentlich und über die API anfragen; fest wird es mit der Zusage des Teams.
module.exports = {
  name: 'room-booking',
  label: 'Raumbuchung',
  description: 'Belegung der Räume nach Datum, Hinweise bei Doppelbelegung, Räume sperren, freigeben und auf Anfrage vermieten.',
  optional: true,
  defaultEnabled: false,
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    require('../../lib/access').registerArea({ key: 'rooms', label: 'Raumbuchung', prefixes: ['/admin/rooms'], module: 'room-booking' });
    locations.registerReference('room_combination_rooms', 'location_id', 'Raumkombination(en)');
    require('../events/occurrence-extensions').extend({
      name: 'room-occupancy',
      isEnabled: () => modules.isEnabled('room-booking'),
      warnings: (occurrence) => require('./occupancy.service').warningsFor(occurrence),
    });
    const reset = require('../../lib/reset');
    reset.registerPart({
      key: 'room_blocks', label: 'Gesperrte Räume', hint: 'Sperren von Hand; Räume, Kombinationen und Freigaben bleiben.', order: 60, optional: true,
      count: reset.count('SELECT COUNT(*) AS n FROM room_blocks'),
      run: (conn) => conn.query('DELETE FROM room_blocks'),
    });
    files.registerReference('room_plan_images', 'file_id');
    locations.registerReference('room_plan_images', 'location_id', 'Planbild');
    locations.extend(require('./plans.service').extension);
    locations.registerReference('room_requests', 'location_id', 'Raumanfrage(n)');
    reset.registerPart({
      key: 'room_requests', label: 'Raumanfragen', order: 20,
      count: reset.count('SELECT COUNT(*) AS n FROM room_requests'),
      run: (conn) => conn.query('DELETE FROM room_requests'),
    });
    require('./mails').register(events);
    require('../../lib/outbox').registerRef('room_request', { label: 'zur Raumanfrage', module: 'room-booking', url: (id) => `/admin/rooms/requests/${id}` });
    app.use(modules.gate('room-booking', requests.pub));
    app.use('/api/rooms', modules.gate('room-booking', requests.api));
    app.use('/api/room-requests', modules.gate('room-booking', requests.tokenApi));
    app.use('/api/room-plans', modules.gate('room-booking', plans.api));
    app.use('/admin/rooms/plan-images', modules.gate('room-booking', plans.admin));
    app.use('/admin/rooms/requests', modules.gate('room-booking', requests.admin));
    app.use('/admin/rooms', modules.gate('room-booking', routes.admin));
    const nav = { group: 'content', module: 'room-booking', sub: true };
    app.locals.nav.push({ href: '/admin/rooms/occupancy', label: 'Belegung', order: 15.2, ...nav }, { href: '/admin/rooms', label: 'Buchbare Räume', order: 15.3, ...nav },
      { href: '/admin/rooms/requests', label: 'Raumanfragen', order: 14.5, group: 'sales', module: 'room-booking' });
  },
};
