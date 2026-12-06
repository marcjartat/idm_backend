const config = require('../../config');
const { requestOk } = require('../../lib/http');
const { decimal, toCents, providerModule } = require('../payments/provider-module');

// PayPal über Orders v2: Bestellung anlegen, Kund:in gibt sie bei PayPal frei, danach ziehen wir den Betrag ein (capture).
// .env: PAYPAL_CLIENT_ID_TEST / PAYPAL_CLIENT_SECRET_TEST (Sandbox-App) und PAYPAL_CLIENT_ID_LIVE / PAYPAL_CLIENT_SECRET_LIVE
// (Live-App) aus dem PayPal-Developer-Dashboard. Test = Sandbox-API, Produktiv = Live-API; umschalten unter Zahlungen.
// Webhook (optional, empfohlen): Ereignisse CHECKOUT.ORDER.APPROVED, PAYMENT.CAPTURE.COMPLETED, PAYMENT.CAPTURE.DENIED.
const BASE = { test: 'https://api-m.sandbox.paypal.com', live: 'https://api-m.paypal.com' };
const m = (mode) => (mode === 'live' ? 'live' : 'test');
const creds = (mode) => config.paypal[m(mode)];

const tokens = {}; // je Modus { value, until }

async function accessToken(mode) {
  const t = tokens[m(mode)];
  if (t && t.until > Date.now() + 60000) return t.value;
  const r = await requestOk({
    method: 'POST', url: `${BASE[m(mode)]}/v1/oauth2/token`, form: { grant_type: 'client_credentials' },
    auth: { user: creds(mode).clientId, pass: creds(mode).clientSecret },
  });
  tokens[m(mode)] = { value: r.json.access_token, until: Date.now() + (Number(r.json.expires_in) || 300) * 1000 };
  return r.json.access_token;
}

const call = async (mode, method, path, json, requestId) => requestOk({
  method, url: `${BASE[m(mode)]}${path}`, bearer: await accessToken(mode), json,
  headers: { Prefer: 'return=representation', ...(requestId ? { 'PayPal-Request-Id': requestId } : {}) },
});

/** Ergebnis aus einer Bestellung (Order) */
function fromOrder(o) {
  const unit = (o.purchase_units || [])[0] || {};
  const capture = ((unit.payments && unit.payments.captures) || [])[0];
  let status = 'open';
  if (o.status === 'VOIDED') status = 'cancelled';
  if (capture) {
    if (capture.status === 'COMPLETED') status = 'paid';
    else if (capture.status === 'PENDING') status = 'processing';
    else if (['DECLINED', 'FAILED'].includes(capture.status)) status = 'failed';
  }
  const amount = capture ? capture.amount : unit.amount;
  return {
    status, providerStatus: capture ? `${o.status}/${capture.status}` : o.status, paymentId: capture ? capture.id : null,
    amountCents: status === 'paid' && amount ? toCents(amount.value) : null, currency: status === 'paid' && amount ? amount.currency_code : null,
  };
}

const adapter = {
  key: 'paypal',
  label: 'PayPal',
  isConfigured: (mode) => !!(creds(mode).clientId && creds(mode).clientSecret),
  setup: 'PAYPAL_CLIENT_ID / PAYPAL_CLIENT_SECRET je mit _TEST (Sandbox) und _LIVE in .env; Webhook in der REST-App anlegen (optional).',

  async createCheckout({ payment, booking, description, returnUrl, cancelUrl }) {
    const r = await call(payment.mode, 'POST', '/v2/checkout/orders', {
      intent: 'CAPTURE',
      purchase_units: [{
        reference_id: payment.id, custom_id: payment.id, invoice_id: `${booking.number}-${payment.id.slice(0, 8)}`,
        description, amount: { currency_code: payment.currency, value: decimal(payment.amount_cents) },
      }],
      payment_source: { paypal: { experience_context: {
        return_url: returnUrl, cancel_url: cancelUrl, user_action: 'PAY_NOW', shipping_preference: 'NO_SHIPPING', locale: 'de-AT',
      } } },
    }, `order_${payment.id}`);
    const link = (r.json.links || []).find((l) => l.rel === 'payer-action' || l.rel === 'approve');
    if (!link) throw new Error('PayPal hat keine Bezahlseite geliefert');
    return { ref: r.json.id, url: link.href };
  },

  /** Status abfragen; eine freigegebene Bestellung wird dabei eingezogen (auch über Benachrichtigung oder Abgleich) */
  async fetchStatus(payment) {
    const path = `/v2/checkout/orders/${encodeURIComponent(payment.provider_ref)}`;
    let o = (await call(payment.mode, 'GET', path)).json;
    if (o.status === 'APPROVED') o = (await call(payment.mode, 'POST', `${path}/capture`, {}, `capture_${payment.id}`)).json;
    return fromOrder(o);
  },

  async refund(payment, amountCents, refundId) {
    let captureId = payment.provider_payment_id;
    if (!captureId) captureId = (await adapter.fetchStatus(payment)).paymentId;
    if (!captureId) throw Object.assign(new Error('Zahlung bei PayPal nicht gefunden'), { permanent: true });
    const r = await call(payment.mode, 'POST', `/v2/payments/captures/${encodeURIComponent(captureId)}/refund`, {
      amount: { value: decimal(amountCents), currency_code: payment.currency }, note_to_payer: 'Erstattung',
    }, `refund_${refundId}`);
    if (['CANCELLED', 'FAILED'].includes(r.json.status)) throw Object.assign(new Error(`Erstattung abgelehnt (${r.json.status})`), { permanent: true });
    return { ref: r.json.id, status: r.json.status === 'COMPLETED' ? 'done' : 'pending' };
  },

  /** Kennung der Bestellung aus der Benachrichtigung; geprüft wird durch eigene Abfrage */
  async webhookRef(req) {
    const res = req.body && req.body.resource;
    if (!res) return null;
    if (String(req.body.event_type || '').startsWith('CHECKOUT.ORDER')) return res.id;
    const related = res.supplementary_data && res.supplementary_data.related_ids;
    return (related && related.order_id) || null;
  },
};

module.exports = providerModule({
  name: 'payments-paypal',
  label: 'PayPal',
  description: 'Bezahlen über PayPal (Orders v2). Zugangsdaten der Sandbox- und Live-App in .env, Test oder Produktiv umschaltbar.',
  adapter,
});
