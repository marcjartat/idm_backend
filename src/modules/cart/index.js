// Optionales Modul: Warenkorb. Es schaltet nur das Sammeln ein: Ist es an, nimmt die Kasse mehrere Positionen auf einmal (orders/cart.js),
// ist es aus, genau eine. Kasse, Zusammenfassung und Aufträge gehören zum Kern und gehen in beiden Fällen.
const modules = require('../../lib/modules');
const i18n = require('../../lib/i18n');

module.exports = {
  name: 'cart',
  label: 'Warenkorb',
  description: 'Mehreres gemeinsam bestellen: Termine, Räume und Produkte in einem Warenkorb, mit einer Bezahlung. Ohne das Modul wird immer eine Sache gebucht, samt Zusätzen.',
  optional: true,
  defaultEnabled: false,
  register() {
    // GET /api/config → checkout: ob es den Warenkorb gibt, und die Beschriftungen der Knöpfe
    require('../../lib/public-config').register(async (lang) => {
      const cart = modules.isEnabled('cart');
      return { checkout: { cart, checkout_label: i18n.t(lang, 'cart.go_checkout'), cart_label: cart ? i18n.t(lang, 'cart.add') : null } };
    });
  },
};
