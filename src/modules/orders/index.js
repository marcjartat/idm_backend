// Kernmodul: Aufträge. Der Auftrag ist die Klammer um alles, was gebucht, angefragt oder gekauft wird:
// Kunde, Nummer, geheimer Link, Gutschein, Zahlung und Summe. Was verkauft wurde, steht in den Positionen
// (order_items); die Einzelheiten führt das jeweilige Modul unter derselben id in seiner eigenen Tabelle
// (kind = booking → bookings). Konzept und nächste Schritte: docs/konzept-verkauf.md.
//
// Noch ohne eigene Seiten: Die Verwaltung arbeitet weiter unter Buchungen.
// Rechnung, Zahlung, Gutscheine und Nachrichten arbeiten mit Aufträgen. Was sie über eine Position wissen müssen,
// meldet deren Modul mit registerKind an (kinds.js), z. B. bookings/order-kind.js.
module.exports = {
  name: 'orders',
  label: 'Aufträge',
  description: 'Gemeinsame Grundlage für alles, was gebucht, angefragt oder gekauft wird: Kunde, Summe und Zahlung.',
  register() {
    require('../../lib/outbox').registerRef('order', { label: 'zum Auftrag', url: async (id) => ((await require('./orders.service').describe([id]))[id] || {}).url });
  },
};
