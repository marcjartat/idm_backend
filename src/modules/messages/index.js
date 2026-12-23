const path = require('path');
const modules = require('../../lib/modules');
const events = require('../../lib/events');
const outbox = require('../../lib/outbox');
const jobs = require('../../lib/jobs');
const files = require('../files');
const routes = require('./messages.routes');
const service = require('./messages.service');

// Optionales Modul (standardmäßig an): Nachrichten zu Buchungen.
// - Vorlagen je Anlass (Buchung bestätigt, Anfrage eingegangen, Warteliste, …) mit Platzhaltern, vom
//   Kunden änderbar; mitgelieferte Standardtexte in templates.js.
// - Versand über die Warteschlange (lib/outbox) im Hintergrund, Protokoll in der Verwaltung.
// - PDF der Buchungsbestätigung als Anhang und zum Herunterladen, mit Logo, Absender und Fußzeile.
// - Erinnerung an fehlende Nachweise (mit dem Modul requirements).
// Ausgelöst wird über Ereignisse der Buchungen (lib/events); das Buchungsmodul kennt dieses Modul nicht.
module.exports = {
  name: 'messages',
  label: 'Nachrichten',
  description: 'E-Mails zu Buchungen nach änderbaren Vorlagen, PDF der Buchungsbestätigung, Erinnerung an fehlende Nachweise.',
  optional: true,
  requires: ['bookings'],
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    // Verwaltungsseiten als Bereich für die Rechte (lib/access.js)
    require('../../lib/access').registerArea({ key: 'messages', label: 'Nachrichten (Vorlagen, Absender, Versand)', prefixes: ['/admin/messages'], module: 'messages' });
    // Arbeitsdaten löschen (lib/reset): Versandprotokoll auf Wunsch
    const reset = require('../../lib/reset');
    reset.registerPart({
      key: 'outbox', label: 'Versandprotokoll (gesendete und wartende Mails)', order: 50, optional: true, default: true,
      hint: 'Wartende Mails werden dann nicht mehr verschickt.', count: reset.count('SELECT COUNT(*) AS n FROM outbox'),
      async run(conn) { await conn.query('DELETE FROM outbox'); },
    });
    const isEnabled = service.isEnabled;
    outbox.registerChannel('email', service.deliverEmail);
    for (const [name, fn] of Object.entries(service.handlers)) events.on(name, fn);
    jobs.register('proof-reminders', 60 * 60 * 1000, service.remindProofs);
    files.registerReference('message_settings', 'logo_file_id');

    const bookings = modules.all().find((m) => m.name === 'bookings');
    bookings.extendBooking({
      name: 'messages',
      isEnabled,
      async adminData(booking) {
        return {
          bookingId: booking.id,
          // Nur Mails; Erstattungen laufen über dieselbe Warteschlange und stehen unter Zahlungen
          entries: await outbox.list({ refType: 'booking', refId: booking.id, channel: 'email', limit: 50 }),
          templates: (await service.listTemplates()).filter((t) => service.manualKeys(t.key)),
          statuses: outbox.STATUSES,
        };
      },
      adminView: 'messages/_booking_admin',
      async publicData() { return {}; },
      publicView: 'messages/_booking_public',
    });
    app.use(modules.gate('messages', modules.gate('bookings', routes.makePublic(bookings))));
    app.use('/admin/messages', modules.gate('messages', routes.admin));
    app.locals.nav.push({ href: '/admin/messages', label: 'Nachrichten', order: 15, group: 'sales', module: 'messages' },
      { href: '/admin/messages/templates', label: 'Vorlagen', order: 15.1, group: 'sales', module: 'messages', sub: true },
      { href: '/admin/messages/settings', label: 'Absender und Layout', order: 15.2, group: 'sales', module: 'messages', sub: true });
  },
};
