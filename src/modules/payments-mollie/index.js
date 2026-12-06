const config = require('../../config');
const { requestOk } = require('../../lib/http');
const { decimal, toCents, isLocal, providerModule } = require('../payments/provider-module');

// Mollie über die Payments API (Bezahlseite bei Mollie: Karte, EPS, Klarna, Apple Pay … je nach Mollie-Konto).
// .env: MOLLIE_API_KEY_TEST (test_…) und MOLLIE_API_KEY_LIVE (live_…); umschalten unter Zahlungen.
// Die Benachrichtigungs-Adresse wird je Zahlung mitgeschickt, nichts einzurichten. Lokal (localhost) schickt Mollie
// keine Benachrichtigung; dann gleicht der Abgleich ab.
const API = 'https://api.mollie.com/v2';
const key = (mode) => config.mollie[mode === 'live' ? 'live' : 'test'].apiKey;

const call = (mode, method, path, json, idempotencyKey) => requestOk({
  method, url: `${API}${path}`, bearer: key(mode), json,
  headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {},
}, (r) => (r.json && (r.json.detail || r.json.title)) || r.body);

const STATUS = { open: 'open', pending: 'processing', authorized: 'processing', paid: 'paid', canceled: 'cancelled', expired: 'expired', failed: 'failed' };

const adapter = {
  key: 'mollie',
  label: 'Mollie',
  hint: 'Kreditkarte, EPS und weitere Zahlungsarten',
  isConfigured: (mode) => !!key(mode),
  setup: 'MOLLIE_API_KEY_TEST / _LIVE in .env. Benachrichtigungen kommen automatisch (nicht bei localhost).',

  async createCheckout({ payment, booking, description, returnUrl, cancelUrl, webhookUrl }) {
    const r = await call(payment.mode, 'POST', '/payments', {
      amount: { currency: payment.currency, value: decimal(payment.amount_cents) },
      description, redirectUrl: returnUrl, cancelUrl,
      webhookUrl: webhookUrl && !isLocal(webhookUrl) ? webhookUrl : undefined,
      locale: 'de_AT', metadata: { payment_id: payment.id, booking_number: booking.number },
    }, `payment_${payment.id}`);
    return { ref: r.json.id, url: r.json._links.checkout.href };
  },

  async fetchStatus(payment) {
    const p = (await call(payment.mode, 'GET', `/payments/${encodeURIComponent(payment.provider_ref)}`)).json;
    const status = STATUS[p.status] || 'open';
    return {
      status, providerStatus: p.status, paymentId: p.id,
      amountCents: status === 'paid' ? toCents(p.amount.value) : null, currency: status === 'paid' ? p.amount.currency : null,
    };
  },

  async refund(payment, amountCents, refundId) {
    const r = await call(payment.mode, 'POST', `/payments/${encodeURIComponent(payment.provider_ref)}/refunds`, {
      amount: { currency: payment.currency, value: decimal(amountCents) }, metadata: { refund_id: refundId },
    }, `refund_${refundId}`);
    if (r.json.status === 'failed' || r.json.status === 'canceled') throw Object.assign(new Error(`Erstattung abgelehnt (${r.json.status})`), { permanent: true });
    return { ref: r.json.id, status: r.json.status === 'refunded' ? 'done' : 'pending' };
  },

  /** Mollie schickt nur id=tr_… (Formular); den Status fragen wir selbst ab */
  async webhookRef(req) {
    return (req.body && typeof req.body.id === 'string' && /^tr_\w+$/.test(req.body.id)) ? req.body.id : null;
  },
};

module.exports = providerModule({
  name: 'payments-mollie',
  label: 'Mollie',
  description: 'Bezahlen über Mollie (Karte, EPS, Klarna u. a.). API-Keys in .env, Test oder Produktiv umschaltbar.',
  adapter,
});
