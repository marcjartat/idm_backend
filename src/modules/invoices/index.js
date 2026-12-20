const path = require('path');
const modules = require('../../lib/modules');
const events = require('../../lib/events');
const files = require('../files');
const routes = require('./invoices.routes');
const service = require('./invoices.service');

// Optionales Modul (standardmäßig an): Rechnungen zu Buchungen.
// - Entsteht mit der Bestätigung (direkte Buchung sofort, Anfrage/Warteliste beim Bestätigen) oder von Hand.
// - Unveränderlich: Abschrift von Empfänger, Absender und Positionen; das PDF wird beim Ausstellen
//   erzeugt und als private Datei gespeichert. Korrektur nur über eine Storno-Rechnung.
// - Stornierung der Buchung: Storno-Rechnung, optional eine Rechnung über eine Stornogebühr.
// - Versand als eigene Mail (Vorlagen „Rechnung“ und „Storno-Rechnung“ im Modul messages).
// - Liste mit CSV-Export für die Buchhaltung.
// Absendername, Anschrift, Logo und Fußzeile kommen aus „Absender und Layout“ (Modul messages).
module.exports = {
  name: 'invoices',
  label: 'Rechnungen',
  description: 'Rechnungen und Storno-Rechnungen zu Buchungen als PDF, Versand per E-Mail, Export für die Buchhaltung.',
  optional: true,
  requires: ['bookings', 'messages'],
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    // Verwaltungsseiten als Bereich für die Rechte (lib/access.js)
    require('../../lib/access').registerArea({ key: 'invoices', label: 'Rechnungen', prefixes: ['/admin/invoices'], module: 'invoices', hint: 'Bearbeiten: erstellen, stornieren, senden, Einstellungen' });
    // Arbeitsdaten löschen (lib/reset): Rechnungen hängen an den Buchungen und gehen mit ihnen
    const reset = require('../../lib/reset');
    reset.registerPart({
      key: 'invoices', label: 'Rechnungen und Stornorechnungen samt PDF', order: 10, count: reset.count('SELECT COUNT(*) AS n FROM invoices'),
      hint: 'Gehören zu den Buchungen. Echte Rechnungen müssen aufbewahrt werden: nur vor dem Echtbetrieb löschen.',
      async run(conn, ctx) {
        await reset.collectFiles(conn, ctx, 'SELECT pdf_file_id AS id FROM invoices WHERE pdf_file_id IS NOT NULL');
        await conn.query('UPDATE invoices SET cancels_invoice_id = NULL, cancelled_by_id = NULL');
        await conn.query('DELETE FROM invoices');
      },
    });
    const isEnabled = service.isEnabled;
    for (const [name, fn] of Object.entries(service.handlers)) events.on(name, fn);
    files.registerReference('invoices', 'pdf_file_id');
    const { PAYMENT_STATUSES } = require('../bookings/bookings.service');
    app.locals.bookingPaymentText = (s) => PAYMENT_STATUSES[s] || s;

    const bookings = modules.all().find((m) => m.name === 'bookings');
    bookings.extendBooking({
      name: 'invoices',
      isEnabled,
      adminData: (booking) => service.adminData(booking),
      adminView: 'invoices/_booking_admin',
      publicData: (booking) => service.publicData(booking),
      publicView: 'invoices/_booking_public',
      cancelData: (booking) => service.cancelData(booking),
      cancelView: 'invoices/_cancel_fields',
      onCancel: (conn, booking, body, user, opts) => service.onCancel(conn, booking, body, user, opts),
      onReduce: (conn, booking, ctx) => service.onReduce(conn, booking, ctx),
    });
    const gate = (r) => modules.gate('invoices', modules.gate('bookings', r));
    app.use(gate(routes.makePublic(bookings)));
    app.use('/admin/invoices', gate(routes.bookingActions(bookings)));
    app.use('/admin/invoices', gate(routes.admin));
    app.locals.nav.push({ href: '/admin/invoices', label: 'Rechnungen', order: 16, group: 'sales', module: 'invoices' });
  },
};
