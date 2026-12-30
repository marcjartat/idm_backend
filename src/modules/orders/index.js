// Kernmodul: Aufträge. Der Auftrag ist die Klammer um alles, was gebucht, angefragt oder gekauft wird:
// Kunde, Nummer, geheimer Link, Gutschein, Zahlung und Summe. Was verkauft wurde, steht in den Positionen
// (order_items); die Einzelheiten führt das jeweilige Modul unter derselben id in seiner eigenen Tabelle
// (kind = booking → bookings). Konzept und nächste Schritte: docs/konzept-verkauf.md.
//
// Ein einzeln gebuchter Termin oder Raum wird auf der Seite seines Moduls bearbeitet, auch Zahlung und Storno führt es dort. Aufträge mit
// mehreren Positionen (Warenkorb, cart.js) und einzeln verkaufte Produkte führen beides selbst (flow.js) und haben eine eigene Seite (order.pages.js).
// Rechnungen und Online-Zahlungen melden ihre Abschnitte einmal an (sections.js), jede Art zeigt sie auf ihren Seiten.
// Rechnung, Zahlung, Gutscheine und Nachrichten arbeiten mit Aufträgen. Was sie über eine Position wissen müssen,
// meldet deren Modul mit registerKind an (kinds.js), z. B. bookings/order-kind.js.
const path = require('path');
const kinds = require('./kinds');

module.exports = {
  name: 'orders',
  label: 'Aufträge',
  description: 'Gemeinsame Grundlage für alles, was gebucht, angefragt oder gekauft wird: Kunde, Summe und Zahlung.',
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    require('../../lib/access').registerArea({
      key: 'orders', label: 'Aufträge', prefixes: ['/admin/orders'],
      hint: 'Gemeinsame Liste. Sie zeigt nur, was die Person auch sonst ansehen darf (Buchungen, Raumbuchung); dort wird auch bearbeitet. Mit „bearbeiten“ auch Aufträge aus dem Warenkorb',
    });
    require('./sections').register(require('./addons.manage').section);
    app.use('/admin/orders', require('./orders.routes').admin);
    const routes = require('./cart.routes');
    app.use('/api/cart', routes.api);
    app.use('/api/orders', routes.orderApi);
    app.use(routes.pub);
    require('./mails').register();
    require('../../lib/jobs').register('order-holds', 60 * 1000, () => require('./flow').expireHolds());
    app.locals.nav.push({
      href: '/admin/orders', label: 'Aufträge', order: 14, group: 'sales', when: () => kinds.enabled().length > 0,
      get also() { return kinds.enabled().map((k) => k.listUrl).filter(Boolean); },
    });
    require('../../lib/outbox').registerRef('order', { label: 'zum Auftrag', url: async (id) => ((await require('./orders.service').describe([id]))[id] || {}).url });
  },
};
