const path = require('path');
const config = require('../../config');
const modules = require('../../lib/modules');
const outbox = require('../../lib/outbox');
const jobs = require('../../lib/jobs');
const routes = require('./payments.routes');
const service = require('./payments.service');

// Optionales Modul (standardmäßig an): Online-Zahlung zu Aufträgen. Was im Auftrag steckt, weiß dieses Modul nicht;
// ob und wie sich etwas bezahlen und halten lässt, sagt das Modul der Position (orders/kinds.js). Bei Buchungen:
// - Je Veranstaltung bzw. Termin einstellbar: nur Rechnung, nur online oder zur Wahl (Buchungseinstellungen).
// - Beim Buchen werden die Plätze gehalten (PAYMENT_HOLD_MINUTES), mit der Zahlung ist die Buchung bestätigt.
//   Ohne Zahlung verfällt die Buchung; über ihren Link lässt sie sich später noch bezahlen (wenn Plätze frei sind).
// - Erstattung beim Stornieren wählbar oder von Hand, über die Warteschlange beim Anbieter ausgeführt.
// Die Anbieter sind eigene Module (payments-stripe, payments-paypal, payments-mollie, payments-unzer) und melden
// sich mit registerProvider an. Schlüssel stehen nur in .env. Lokal gibt es eine eingebaute Testzahlung.
module.exports = {
  name: 'payments',
  label: 'Online-Zahlung',
  description: 'Bezahlen beim Buchen über Zahlungsanbieter, Plätze werden gehalten, Erstattung beim Stornieren.',
  optional: true,
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    // Verwaltungsseiten als Bereich für die Rechte (lib/access.js)
    require('../../lib/access').registerArea({ key: 'payments', label: 'Online-Zahlungen', prefixes: ['/admin/payments'], module: 'payments', hint: 'Bearbeiten: Status abfragen, Erstattungen (Test/Produktiv umschalten nur Admins)' });
    // Arbeitsdaten löschen (lib/reset): Zahlungen hängen an den Aufträgen und gehen mit ihnen
    const reset = require('../../lib/reset');
    reset.registerPart({
      key: 'payments', label: 'Zahlungen und Erstattungen', order: 12, count: reset.count('SELECT COUNT(*) AS n FROM payments'),
      hint: 'Gehören zu den Buchungen. Beim Zahlungsanbieter bleiben sie erhalten.',
      async run(conn) {
        await conn.query('DELETE FROM payment_refunds');
        await conn.query('DELETE FROM payments');
      },
    });
    const isEnabled = service.isEnabled;
    service.registerProvider(require('./test-provider'));
    modules.onLoad(service.loadModes);
    require('../orders/amounts').setPaymentHook({ isEnabled, providers: service.providers, holdMinutes: config.payments.holdMinutes, labelOf: service.labelOf });
    // Abschnitte auf den Seiten der Buchungen
    const bookings = modules.all().find((m) => m.name === 'bookings');
    if (bookings) bookings.extendBooking({
      name: 'payments',
      isEnabled,
      adminData: (booking) => service.adminData({ ...booking, id: booking.order_id }),
      adminView: 'payments/_booking_admin',
      publicData: (booking) => service.publicData(booking.order_id),
      publicView: 'payments/_booking_public',
      cancelData: (booking) => service.cancelData(booking.order_id),
      cancelView: 'payments/_cancel_fields',
      onCancel: (conn, booking, body, user, opts) => service.onCancel(conn, booking.order_id, body, user, opts),
      onReduce: (conn, booking, ctx) => service.onReduce(conn, booking.order_id, ctx),
      apiData: (booking) => service.apiData(booking.order_id),
    });
    outbox.registerChannel('payment_refund', service.deliverRefund);
    jobs.register('payments-reconcile', 5 * 60 * 1000, service.reconcile);
    app.locals.paymentProviderLabel = service.labelOf;

    const gate = (r) => modules.gate('payments', r);
    app.use(gate(routes.pub));
    app.use('/api/bookings', gate(routes.api));
    app.use('/admin/payments', gate(routes.orderActions));
    app.use('/admin/payments', gate(routes.admin));
    app.locals.nav.push({ href: '/admin/payments', label: 'Zahlungen', order: 17, group: 'sales', module: 'payments' });
  },
  /** Für die Anbieter-Module: registerProvider(adapter, moduleName) */
  registerProvider: service.registerProvider,
};
