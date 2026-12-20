const path = require('path');
const modules = require('../../lib/modules');
const codes = require('../../lib/codes');
const service = require('./checkin.service');
const routes = require('./checkin.routes');

// Optionales Modul: Check-in per QR-Code.
// - Meldet die Aktion „checkin“ für Tickets an (lib/codes). An der Buchungsart wählbar unter „Tickets mit QR-Code“;
//   jede Person bzw. jeder Platz bekommt mit der Bestätigung ein Ticket.
// - Scannen: Handykamera auf den QR-Code → /c/<code>. Wer das Recht „Check-in“ hat, checkt damit ein
//   (automatisch; Warnung bei zweitem Scan am selben Tag oder an einem Tag außerhalb des Termins).
// - Anwesenheit je Termin und Tag, von Hand einchecken und zurücknehmen, Export als CSV.
module.exports = {
  name: 'checkin',
  label: 'Check-in',
  description: 'Tickets mit QR-Code zum Einchecken vor Ort, Anwesenheit je Termin und Tag, Export als CSV.',
  optional: true,
  requires: ['bookings'],
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    require('../../lib/access').registerArea({ key: 'checkin', label: 'Check-in', prefixes: ['/admin/checkin'], module: 'checkin', hint: 'Bearbeiten: per QR-Code und von Hand einchecken, zurücknehmen' });
    codes.registerAction(service.action);
    // Berichte (Modul reports): Anwesenheit, Spalte „Eingecheckt“
    require('./checkin.reports').register();
    app.use('/admin/checkin', modules.gate('checkin', routes.admin));
    app.locals.nav.push({ href: '/admin/checkin', label: 'Check-in', order: 16, group: 'sales', module: 'checkin' });
  },
};
