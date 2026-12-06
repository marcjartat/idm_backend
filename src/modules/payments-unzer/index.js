const config = require('../../config');
const { requestOk } = require('../../lib/http');
const { decimal, toCents, providerModule } = require('../payments/provider-module');

// Unzer über die Payment Page v2 (gehostete Bezahlseite bei Unzer).
// .env: UNZER_PRIVATE_KEY_TEST (s-priv-…, Sandbox) und UNZER_PRIVATE_KEY_LIVE (p-priv-…); umschalten unter Zahlungen.
// Die Bezahlseite läuft nach 60 Minuten ab.
// Webhook: im Unzer Insights-Portal bzw. per API auf die angezeigte Adresse registrieren (Ereignisse payment.*).
// Hinweis: noch nicht mit einem Sandbox-Konto geprüft, vor dem ersten Live-Einsatz im Testmodus durchspielen.
const m = (mode) => (mode === 'live' ? 'live' : 'test');
const key = (mode) => config.unzer[m(mode)].privateKey;
const TOKEN = { test: 'https://token.test.upcgw.com/v1/auth/token', live: 'https://token.upcgw.com/v1/auth/token' };
const PAYPAGE = { test: 'https://paypage.test.unzer.com/v2/merchant/paypage', live: 'https://paypage.unzer.com/v2/merchant/paypage' };
const API = 'https://api.unzer.com/v1'; // klassische API, Sandbox oder live je nach Schlüssel

const tokens = {}; // je Modus { value, until }

async function accessToken(mode) {
  const t = tokens[m(mode)];
  if (t && t.until > Date.now() + 30000) return t.value;
  const r = await requestOk({ method: 'POST', url: TOKEN[m(mode)], auth: { user: key(mode), pass: '' } });
  tokens[m(mode)] = { value: r.json.accessToken, until: Date.now() + 6 * 60000 }; // gilt etwa 7 Minuten
  return r.json.accessToken;
}

const api = (mode, method, path, json) => requestOk({ method, url: `${API}${path}`, auth: { user: key(mode), pass: '' }, json },
  (r) => (r.json && r.json.errors && r.json.errors[0] && (r.json.errors[0].merchantMessage || r.json.errors[0].customerMessage)) || r.body);

const STATE = { completed: 'paid', pending: 'processing', payment_review: 'processing', canceled: 'cancelled', partly: 'processing', chargeback: 'failed', create: 'open' };

/** Kennung der Zahlung (s-pay-…) zur Bezahlseite, sobald es einen Versuch gibt */
async function paymentIdOf(payment) {
  if (payment.provider_payment_id) return payment.provider_payment_id;
  const r = await requestOk({ method: 'GET', url: `${PAYPAGE[m(payment.mode)]}/${encodeURIComponent(payment.provider_ref)}`, bearer: await accessToken(payment.mode) });
  const list = r.json.payments || [];
  const last = list[list.length - 1];
  return last ? last.paymentId : null;
}

const adapter = {
  key: 'unzer',
  label: 'Unzer',
  hint: 'Kreditkarte, EPS und weitere Zahlungsarten',
  isConfigured: (mode) => !!key(mode),
  setup: 'UNZER_PRIVATE_KEY_TEST / _LIVE in .env. Noch nicht mit einem Sandbox-Konto geprüft.',

  async createCheckout({ payment, booking, returnUrl, cancelUrl }) {
    const r = await requestOk({
      method: 'POST', url: PAYPAGE[m(payment.mode)], bearer: await accessToken(payment.mode),
      json: {
        mode: 'charge', type: 'hosted', amount: decimal(payment.amount_cents), currency: payment.currency,
        orderId: payment.id, invoiceId: booking.number,
        urls: { returnSuccess: returnUrl, returnPending: returnUrl, returnFailure: returnUrl, returnCancel: cancelUrl },
      },
    });
    return { ref: r.json.paypageId, url: r.json.redirectUrl };
  },

  async fetchStatus(payment) {
    const pid = await paymentIdOf(payment);
    if (!pid) return { status: 'open', providerStatus: 'paypage' };
    const p = (await api(payment.mode, 'GET', `/payments/${encodeURIComponent(pid)}`)).json;
    const name = p.state && p.state.name;
    const status = STATE[name] || 'open';
    return {
      status, providerStatus: name, paymentId: pid,
      amountCents: status === 'paid' && p.amount ? toCents(p.amount.total) : null,
      currency: status === 'paid' && p.amount ? p.amount.currency : null,
    };
  },

  /** Erstattung = Storno (cancel) auf die Belastung (charge) */
  async refund(payment, amountCents) {
    const pid = await paymentIdOf(payment);
    if (!pid) throw Object.assign(new Error('Zahlung bei Unzer nicht gefunden'), { permanent: true });
    const p = (await api(payment.mode, 'GET', `/payments/${encodeURIComponent(pid)}`)).json;
    const charge = (p.transactions || []).find((t) => t.type === 'charge' && /\/charges\/([^/]+)$/.test(t.url || ''));
    if (!charge) throw Object.assign(new Error('Keine Belastung zur Zahlung gefunden'), { permanent: true });
    const chargeId = charge.url.match(/\/charges\/([^/]+)$/)[1];
    const r = await api(payment.mode, 'POST', `/payments/${encodeURIComponent(pid)}/charges/${encodeURIComponent(chargeId)}/cancels`, { amount: decimal(amountCents) });
    return { ref: r.json.id, status: 'done' };
  },

  /** Unzer schickt { event, paymentId, retrieveUrl } ohne Signatur; den Status fragen wir selbst ab */
  async webhookRef(req) {
    const b = req.body || {};
    if (typeof b.paymentId === 'string') return b.paymentId;
    const match = String(b.retrieveUrl || '').match(/\/payments\/([sp]-pay-\d+)/);
    return match ? match[1] : null;
  },
};

module.exports = providerModule({
  name: 'payments-unzer',
  label: 'Unzer',
  description: 'Bezahlen über die Unzer Payment Page. Private Schlüssel in .env, Test oder Produktiv umschaltbar. Noch mit Sandbox prüfen.',
  adapter,
});
