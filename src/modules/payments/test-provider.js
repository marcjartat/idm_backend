const config = require('../../config');
const repo = require('./payments.repository');

// Eingebaute Testzahlung ohne Anbieter: eine eigene Seite mit „Bezahlen“, „Fehlschlagen“, „Abbrechen“.
// Nur eingeschaltet, solange PUBLIC_URL auf localhost zeigt (oder PAYMENT_TEST_PROVIDER=true).
// Das Ergebnis steht in provider_status und wird wie bei einem echten Anbieter abgefragt.
const OUTCOME = { paid: 'paid', failed: 'failed', cancelled: 'cancelled', processing: 'processing' };

module.exports = {
  key: 'test',
  label: 'Testzahlung',
  hint: 'nur zum Ausprobieren, es fließt kein Geld',
  testOnly: true,
  isConfigured: () => config.payments.testProvider,
  setup: 'Eingebaut, nur lokal aktiv (PAYMENT_TEST_PROVIDER).',
  async createCheckout({ payment }) {
    return { ref: `test_${payment.id}`, url: `${config.publicUrl}/zahlung/test/${payment.id}` };
  },
  async fetchStatus(payment) {
    const p = await repo.findById(payment.id);
    const s = p && p.provider_status;
    return { status: OUTCOME[s] || 'open', providerStatus: s || 'open' };
  },
  async refund(payment, amount, refundId) {
    return { ref: `test_refund_${refundId}`, status: 'done' };
  },
};
