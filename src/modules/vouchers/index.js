const path = require('path');
const modules = require('../../lib/modules');
const routes = require('./vouchers.routes');

// Optionales Modul: Gutscheine.
// - Wertgutschein: Guthaben, beim Buchen wie eine Zahlung angerechnet; das Restguthaben bleibt auf dem Code.
//   Storno: der Anteil kommt zurück auf den Gutschein (ist er abgelaufen, gilt er wieder eine einstellbare Zeit).
// - Rabattcode: Prozent oder Betrag als Rabattzeile (senkt auch die Umsatzsteuer), mit Bedingungen.
// - Ein Code je Buchung: Feld voucher_code im Buchungsformular bzw. in POST /api/occurrences/:id/bookings,
//   Prüfen vorab mit POST /api/vouchers/check. Verkauft wird vorerst nicht im Frontend; das Team legt Gutscheine an,
//   druckt das PDF oder schickt es per Mail.
// Eingelöst wird zu einem Auftrag. Das Modul, das verkauft (z. B. bookings), ruft den Dienst selbst auf (Anrechnen, Rabatt, Zurückbuchen), siehe bookings.service.
module.exports = {
  name: 'vouchers',
  label: 'Gutscheine',
  description: 'Wertgutscheine mit Restguthaben und Rabattcodes mit Bedingungen, einlösbar beim Buchen, Gutschein als PDF und per Mail.',
  optional: true,
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    require('../../lib/access').registerArea({ key: 'vouchers', label: 'Gutscheine', prefixes: ['/admin/vouchers'], module: 'vouchers', hint: 'Bearbeiten: anlegen, ändern, Guthaben korrigieren, sperren, versenden, Einstellungen' });
    // Arbeitsdaten löschen (lib/reset)
    const reset = require('../../lib/reset');
    reset.registerPart({
      key: 'vouchers', label: 'Gutscheine und Rabattcodes samt Kontobuch', order: 15, optional: true, default: true,
      count: reset.count('SELECT COUNT(*) AS n FROM vouchers'),
      async run(conn) {
        await conn.query('UPDATE orders SET voucher_id = NULL WHERE voucher_id IS NOT NULL');
        await conn.query('DELETE FROM vouchers');
      },
      // Bleiben die Gutscheine: Einlösungen der gelöschten Aufträge und Bindung an gelöschte Veranstaltungen entfernen
      async always(conn) {
        await conn.query('DELETE FROM voucher_transactions WHERE order_id IS NOT NULL');
        await conn.query("DELETE FROM voucher_scopes WHERE target = 'event'");
      },
    });
    require('../../lib/outbox').registerRef('voucher', { label: 'zum Gutschein', module: 'vouchers', url: (id) => `/admin/vouchers/${id}` });
    // Gutschein-PDF als Anhang einer Mail (Modul messages)
    require('../messages/messages.service').registerAttachment('voucher_pdf', (a) => require('./voucher-mail').pdfFile(a.voucher_id));
    app.use('/api/vouchers', modules.gate('vouchers', routes.api));
    app.use('/admin/vouchers', modules.gate('vouchers', routes.admin));
    app.locals.nav.push({ href: '/admin/vouchers', label: 'Gutscheine', order: 15.5, group: 'sales', module: 'vouchers' });
  },
};
