const crypto = require('crypto');
const config = require('../../config');
const { requestOk, HttpError } = require('../../lib/http');
const { providerModule } = require('../payments/provider-module');

// Stripe über Checkout Sessions (Bezahlseite bei Stripe: Karte, Apple/Google Pay, EPS, SEPA … je nach Stripe-Konto).
// .env: STRIPE_SECRET_KEY_TEST (sk_test_…) und STRIPE_SECRET_KEY_LIVE (sk_live_…), optional je ein
// STRIPE_WEBHOOK_SECRET_TEST / _LIVE (whsec_…) zum Prüfen der Signatur. Welcher Satz gilt: Verwaltung → Zahlungen.
// Webhook im Stripe-Dashboard (im Test- und im Live-Bereich je einmal): Ereignisse checkout.session.completed,
// checkout.session.async_payment_succeeded, checkout.session.async_payment_failed, checkout.session.expired.
const API = 'https://api.stripe.com/v1';
const keys = (mode) => config.stripe[mode === 'live' ? 'live' : 'test'];

const call = (mode, method, path, form, idempotencyKey) => requestOk({
  method, url: `${API}${path}`, bearer: keys(mode).secretKey, form,
  headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {},
});

/** Signatur der Benachrichtigung prüfen (Header Stripe-Signature: t=…,v1=…) */
function verifySignature(raw, header, secret) {
  const items = String(header || '').split(',');
  const t = (items.find((s) => s.startsWith('t=')) || '').slice(2);
  const sigs = items.filter((s) => s.startsWith('v1=')).map((s) => s.slice(3));
  if (!t || !sigs.length || !raw) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${raw.toString('utf8')}`).digest('hex');
  return sigs.some((s) => s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
}

const adapter = {
  key: 'stripe',
  label: 'Stripe',
  hint: 'Kreditkarte und weitere Zahlungsarten',
  isConfigured: (mode) => !!keys(mode).secretKey,
  setup: 'STRIPE_SECRET_KEY_TEST / _LIVE in .env; Webhook im Stripe-Dashboard anlegen und STRIPE_WEBHOOK_SECRET_TEST / _LIVE setzen.',

  async createCheckout({ payment, booking, description, returnUrl, cancelUrl }) {
    const r = await call(payment.mode, 'POST', '/checkout/sessions', {
      mode: 'payment',
      success_url: returnUrl,
      cancel_url: cancelUrl,
      client_reference_id: payment.id,
      customer_email: booking.email || undefined,
      locale: 'de',
      // Mindestens 30 Minuten (Vorgabe von Stripe), etwas länger als die Plätze gehalten werden
      expires_at: Math.floor(Date.now() / 1000) + Math.max(31, config.payments.holdMinutes + 1) * 60,
      line_items: { 0: { quantity: 1, price_data: { currency: payment.currency.toLowerCase(), unit_amount: payment.amount_cents, product_data: { name: description } } } },
      metadata: { payment_id: payment.id, booking_number: booking.number },
      payment_intent_data: { metadata: { payment_id: payment.id, booking_number: booking.number }, description },
    }, `checkout_${payment.id}`);
    return { ref: r.json.id, url: r.json.url };
  },

  async fetchStatus(payment) {
    const s = (await call(payment.mode, 'GET', `/checkout/sessions/${encodeURIComponent(payment.provider_ref)}`)).json;
    let status = 'open';
    if (s.payment_status === 'paid') status = 'paid';
    else if (s.status === 'complete') status = 'processing'; // z. B. SEPA-Lastschrift, Bestätigung folgt
    else if (s.status === 'expired') status = 'expired';
    return {
      status, providerStatus: `${s.status}/${s.payment_status}`,
      paymentId: typeof s.payment_intent === 'string' ? s.payment_intent : s.payment_intent && s.payment_intent.id,
      amountCents: s.amount_total, currency: s.currency,
    };
  },

  async refund(payment, amountCents, refundId) {
    let pi = payment.provider_payment_id;
    if (!pi) pi = (await adapter.fetchStatus(payment)).paymentId;
    if (!pi) throw Object.assign(new Error('Zahlung bei Stripe nicht gefunden'), { permanent: true });
    const r = await call(payment.mode, 'POST', '/refunds', { payment_intent: pi, amount: amountCents, metadata: { refund_id: refundId } }, `refund_${refundId}`);
    if (r.json.status === 'failed' || r.json.status === 'canceled') throw Object.assign(new Error(`Erstattung abgelehnt (${r.json.status})`), { permanent: true });
    return { ref: r.json.id, status: r.json.status === 'succeeded' ? 'done' : 'pending' };
  },

  /** Ist ein Signing Secret gesetzt (Test oder Live), muss die Signatur zu einem davon passen */
  async webhookRef(req) {
    const secrets = [keys('test').webhookSecret, keys('live').webhookSecret].filter(Boolean);
    if (secrets.length && !secrets.some((s) => verifySignature(req.rawBody, req.headers['stripe-signature'], s))) throw new HttpError(400, 'Ungültige Signatur');
    const obj = req.body && req.body.data && req.body.data.object;
    if (!obj || obj.object !== 'checkout.session') return null;
    return obj.id;
  },
};

module.exports = providerModule({
  name: 'payments-stripe',
  label: 'Stripe',
  description: 'Bezahlen über Stripe Checkout (Karte und weitere Zahlungsarten). Schlüssel in .env, Test oder Produktiv umschaltbar.',
  adapter,
});
