const path = require('path');
const modules = require('../../lib/modules');
const locations = require('../locations');
const routes = require('./rooms.routes');

// Optionales Modul: Räume vermieten. Braucht nur die Orte. Ist das Modul „Raumpläne“ an, kommen Hinweise zur Erreichbarkeit dazu.
// Belegung ergibt sich aus Terminen und Sperren. Konflikte sind Hinweise und verhindern nichts. Die Buchung selbst folgt.
module.exports = {
  name: 'room-booking',
  label: 'Raumbuchung',
  description: 'Belegung der Räume nach Datum, Hinweise bei Doppelbelegung, Räume sperren und zur Buchung freigeben. Im Aufbau: Die Buchung selbst folgt.',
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
    const inTx = async (conn, sql) => Number((await conn.query(sql))[0][0].n);
    require('../../lib/reset').registerPart({
      key: 'room_blocks', label: 'Gesperrte Räume', hint: 'Sperren von Hand; Räume, Kombinationen und Freigaben bleiben.', order: 60, optional: true,
      count: (conn) => inTx(conn, 'SELECT COUNT(*) AS n FROM room_blocks'),
      run: (conn) => conn.query('DELETE FROM room_blocks'),
    });
    app.use('/admin/rooms', modules.gate('room-booking', routes.admin));
    const nav = { group: 'content', module: 'room-booking', sub: true };
    app.locals.nav.push({ href: '/admin/rooms/occupancy', label: 'Belegung', order: 15.2, ...nav }, { href: '/admin/rooms', label: 'Buchbare Räume', order: 15.3, ...nav });
  },
};
