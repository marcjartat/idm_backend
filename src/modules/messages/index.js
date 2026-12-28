const path = require('path');
const modules = require('../../lib/modules');
const outbox = require('../../lib/outbox');
const files = require('../files');
const routes = require('./messages.routes');
const service = require('./messages.service');

// Optionales Modul (standardmäßig an): Nachrichten. Andere Module bringen Vorlagen mit (registerTemplates) oder
// verschicken zu einem Auftrag (queueForOrder); ohne Buchungen läuft es genauso. Zu Buchungen (booking-messages.js):
// - Vorlagen je Anlass (Buchung bestätigt, Anfrage eingegangen, Warteliste, …) mit Platzhaltern, vom
//   Kunden änderbar; mitgelieferte Standardtexte in templates.js.
// - Versand über die Warteschlange (lib/outbox) im Hintergrund, Protokoll in der Verwaltung.
// - PDF der Buchungsbestätigung als Anhang und zum Herunterladen, mit Logo, Absender und Fußzeile.
// - Erinnerung an fehlende Nachweise (mit dem Modul requirements).
// Ausgelöst wird über Ereignisse der Buchungen (lib/events); das Buchungsmodul kennt dieses Modul nicht.
module.exports = {
  name: 'messages',
  label: 'Nachrichten',
  description: 'E-Mails zu Buchungen und Anfragen nach änderbaren Vorlagen, PDF der Buchungsbestätigung, Erinnerung an fehlende Nachweise.',
  optional: true,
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
    outbox.registerChannel('email', service.deliverEmail);
    files.registerReference('message_settings', 'logo_file_id');

    const bookings = modules.all().find((m) => m.name === 'bookings');
    if (bookings) {
      require('./booking-messages').register(bookings);
      const r = routes.forBookings(bookings);
      const gate = (x) => modules.gate('messages', modules.gate('bookings', x));
      app.use(gate(r.pub));
      app.use('/admin/messages', gate(r.admin));
    }
    app.use('/admin/messages', modules.gate('messages', routes.admin));
    app.locals.nav.push({ href: '/admin/messages', label: 'Nachrichten', order: 15, group: 'sales', module: 'messages' },
      { href: '/admin/messages/templates', label: 'Vorlagen', order: 15.1, group: 'sales', module: 'messages', sub: true },
      { href: '/admin/messages/settings', label: 'Absender und Layout', order: 15.2, group: 'sales', module: 'messages', sub: true });
  },
};
