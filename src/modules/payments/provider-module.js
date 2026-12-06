const modules = require('../../lib/modules');

// Hilfen für die Anbieter-Module (payments-stripe, payments-paypal, …)

/** Cent → Betrag als Text mit Punkt, z. B. 19000 → '190.00' */
const decimal = (cents) => (cents / 100).toFixed(2);

/** '190.00' → 19000 */
const toCents = (value) => (value == null || value === '' ? null : Math.round(Number(value) * 100));

/** Lokale Adresse? Dann schicken Anbieter keine Benachrichtigungen (Webhook-URL weglassen). */
const isLocal = (url) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(url || '');

/**
 * Moduldefinition eines Anbieters. adapter: siehe payments.service.js
 *   providerModule({ name: 'payments-stripe', label: 'Stripe', description, adapter })
 */
function providerModule({ name, label, description, adapter }) {
  return {
    name,
    label: `Online-Zahlung: ${label}`,
    description,
    optional: true,
    defaultEnabled: false,
    requires: ['payments'],
    register() {
      modules.all().find((m) => m.name === 'payments').registerProvider(adapter, name);
    },
  };
}

module.exports = { decimal, toCents, isLocal, providerModule };
