const path = require('path');
const modules = require('../../lib/modules');
const locations = require('../locations');
const routes = require('./rooms.routes');

// Optionales Modul: Räume vermieten. Braucht nur die Orte. Ist das Modul „Raumpläne“ an, kommen Hinweise zur Erreichbarkeit dazu.
// Bisher: Freigabe einzelner Räume und Kombinationen. Belegung und Buchung folgen.
module.exports = {
  name: 'room-booking',
  label: 'Raumbuchung',
  description: 'Räume einzeln oder als Kombination zur Buchung freigeben. Im Aufbau: Belegung und Buchung folgen.',
  optional: true,
  defaultEnabled: false,
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    require('../../lib/access').registerArea({ key: 'rooms', label: 'Raumbuchung', prefixes: ['/admin/rooms'], module: 'room-booking' });
    locations.registerReference('room_combination_rooms', 'location_id', 'Raumkombination(en)');
    app.use('/admin/rooms', modules.gate('room-booking', routes.admin));
    app.locals.nav.push({ href: '/admin/rooms', label: 'Buchbare Räume', order: 15.2, group: 'content', module: 'room-booking', sub: true });
  },
};
