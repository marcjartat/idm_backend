const path = require('path');
const modules = require('../../lib/modules');
const extensions = require('./extensions');

// Optionales Modul: Produkte (Ware, Leihgegenstände, Dienstleistungen). Als Zusätze zu Terminen und Räumen (provider.js) und, wo angehakt,
// einzeln zu kaufen bzw. auszuleihen (sales.js, über den Warenkorb in orders/cart.js). Wo ein Produkt als Zusatz
// angeboten wird, steht an der Veranstaltung, am Termin, am Ort oder an der Raumkombination (offers.js). Gebuchte Zusätze gehören zum
// Auftrag (orders/addons.js) und bleiben dort lesbar, auch wenn dieses Modul aus ist. Preise bringt das Modul „Preise“ mit.
module.exports = {
  name: 'products',
  label: 'Produkte',
  description: 'Ware, Leihgegenstände und Dienstleistungen als Zusätze zu Terminen und Räumen oder einzeln, z. B. Mittagessen oder Beamer, mit Bestand. Preise brauchen das Modul „Preise“.',
  optional: true,
  defaultEnabled: false,
  viewsDir: path.join(__dirname, 'views'),
  extend: extensions.extend,
  priceTarget: {
    type: 'product', label: 'Produkte', singular: 'Produkt', table: 'product_prices', fk: 'product_id', settings: 'product_pricing',
    modes: ['prices', 'free', 'on_request'],
    hint: 'Ohne Angabe oder „Preis auf Anfrage“: Kund:innen fragen den Zusatz an, das Team nennt den Preis. „Pro Tag“ und „pro Stunde“ rechnen mit der Dauer des Termins bzw. der Raumbuchung, „pauschal“ zählt unabhängig von der Menge.',
  },
  register(app) {
    const isEnabled = () => modules.isEnabled('products');
    require('../../lib/access').registerArea({ key: 'products', label: 'Produkte', prefixes: ['/admin/products'], module: 'products', hint: 'Produkte, Preise und Bestand. Wo sie angeboten werden, steht bei Veranstaltungen, Terminen und Räumen' });
    require('../orders/addons').setProvider(require('./provider'));
    require('../files').registerReference('products', 'image_file_id');
    const { extension } = require('./offers');
    const events = modules.all().find((m) => m.name === 'events');
    events.extend(extension('event_id', () => [], isEnabled));
    events.extendOccurrence(extension('occurrence_id', (o) => [{ column: 'event_id', id: o.event_id }], isEnabled));
    const reset = require('../../lib/reset');
    reset.registerPart({
      key: 'products', label: 'Produkte mit Preisen und Angeboten', order: 42, optional: true, default: false, count: reset.count('SELECT COUNT(*) AS n FROM products'),
      async run(conn, ctx) {
        await reset.collectFiles(conn, ctx, 'SELECT image_file_id AS id FROM products WHERE image_file_id IS NOT NULL');
        await conn.query('DELETE FROM products');
      },
    });
    const sales = require('./sales');
    require('../orders/orders.service').registerKind(sales.kind);
    app.use('/api/products', modules.gate('products', sales.api));
    reset.registerPart({
      key: 'product_sales', label: 'Bestellungen einzelner Produkte', order: 21, count: reset.count('SELECT COUNT(*) AS n FROM product_sales'),
      run: (conn) => conn.query("DELETE FROM orders WHERE id IN (SELECT order_id FROM order_items WHERE kind = 'product')"),
    });
    require('./mails').register();
    require('../../lib/reports').registerReport(require('./products.reports'));
    app.use('/admin/products', modules.gate('products', require('./products.routes').admin));
    app.locals.nav.push({ href: '/admin/products', label: 'Produkte', order: 19.5, group: 'content', module: 'products' });
  },
};
