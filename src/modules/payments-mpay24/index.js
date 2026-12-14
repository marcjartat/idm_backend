const config = require('../../config');
const { requestOk } = require('../../lib/http');
const { decimal, isLocal, providerModule } = require('../payments/provider-module');

// mPAY24 (Unzer Austria) über die Bezahlseite (SOAP-Schnittstelle ETP 1.5, SelectPayment). Eine REST-API gibt es nicht.
// .env: MPAY24_MERCHANT_ID_TEST (beginnt mit 9) und MPAY24_SOAP_PASSWORD_TEST, ebenso _LIVE (Händler-ID beginnt mit 7);
// Test- und Produktivsystem sind getrennte Konten. Umschalten unter Zahlungen.
// Anmeldung: HTTP Basic mit „u“ + Händler-ID und dem SOAP-Passwort.
// Benachrichtigung: mPAY24 ruft die Confirmation-URL per GET auf (TID, STATUS, MPAYTID …, ohne Signatur);
// wie bei allen Anbietern fragen wir den Status danach selbst ab (TransactionStatus).
// Erstattung: abgerechnete Zahlung (BILLED) per ManualCredit, nur reservierte (RESERVED, manuelle Abrechnung)
// per ManualReverse, dann nur als volle Erstattung. Laut mPAY24 meist nur eine Gutschrift je Zahlung.
// Hinweis: noch nicht mit einem Testkonto geprüft, vor dem ersten Live-Einsatz im Testmodus durchspielen.
const m = (mode) => (mode === 'live' ? 'live' : 'test');
const creds = (mode) => config.mpay24[m(mode)];
const ENDPOINT = { test: 'https://test.mpay24.com/app/bin/etpproxy_v15', live: 'https://www.mpay24.com/app/bin/etpproxy_v15' };
const NS = 'https://www.mpay24.com/soap/etp/1.5/ETP.wsdl';
// Sprachen der Bezahlseite (TemplateSet Language)
const LANGS = { de: 'DE', en: 'EN', it: 'IT', es: 'ES', fr: 'FR', nl: 'NL', cs: 'CS', pl: 'PL', hu: 'HU', sk: 'SK', sl: 'SL', hr: 'HR' };

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);
const unesc = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** Erstes Element <name>…</name> der Antwort (ohne Namensraum-Präfix), entschlüsselt; null, wenn es fehlt */
function tag(xml, name) {
  const r = new RegExp(`<(?:\\w+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${name}>`).exec(xml);
  return r ? unesc(r[1].trim()) : null;
}

/** <parameter><name>X</name><value>Y</value></parameter> → { X: Y } (TransactionStatus) */
function params(xml) {
  const out = {};
  const re = /<(?:\w+:)?parameter(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?parameter>/g;
  for (let r = re.exec(xml); r; r = re.exec(xml)) {
    const name = tag(r[1], 'name');
    if (name) out[name.toUpperCase()] = tag(r[1], 'value');
  }
  return out;
}

/** SOAP-Aufruf; body: Inhalt des Operations-Elements (ohne merchantID). → Antwort-XML; wirft bei status ERROR */
async function soap(mode, operation, body) {
  const c = creds(mode);
  const envelope = `<?xml version="1.0" encoding="UTF-8"?>
<SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/" xmlns:etp="${NS}"><SOAP-ENV:Body><etp:${operation}><merchantID>${esc(c.merchantId)}</merchantID>${body}</etp:${operation}></SOAP-ENV:Body></SOAP-ENV:Envelope>`;
  const r = await requestOk({
    method: 'POST', url: ENDPOINT[m(mode)], auth: { user: `u${c.merchantId}`, pass: c.password },
    raw: envelope, headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: `"${NS}#${operation}"`, Accept: 'text/xml' },
  }, (res) => tag(res.body || '', 'faultstring') || (res.status === 401 ? 'Anmeldung abgelehnt (Händler-ID oder SOAP-Passwort falsch)' : res.body));
  const xml = r.body || '';
  if (tag(xml, 'status') !== 'OK') {
    const msg = tag(xml, 'errText') || tag(xml, 'returnCode') || tag(xml, 'faultstring') || 'unbekannter Fehler';
    // Abweisung durch mPAY24: nicht wiederholen
    throw Object.assign(new Error(`mPAY24 ${operation}: ${msg}`), { permanent: true, returnCode: tag(xml, 'returnCode') });
  }
  return xml;
}

/** Transaktions-ID beim Händler (Tid, höchstens 32 Zeichen): die Zahlungs-ID ohne Bindestriche */
const tidOf = (payment) => String(payment.id).replace(/-/g, '');

/** Zustand der Transaktion → { STATUS, MPAYTID, PRICE, CURRENCY, … } */
async function transaction(payment, { byMpayTid = true } = {}) {
  const sel = byMpayTid && payment.provider_payment_id
    ? `<mpayTID>${esc(payment.provider_payment_id)}</mpayTID>` : `<tid>${esc(payment.provider_ref || tidOf(payment))}</tid>`;
  try {
    return params(await soap(payment.mode, 'TransactionStatus', sel));
  } catch (err) {
    // Noch keine Transaktion (Bezahlseite nicht abgeschlossen)
    if (err.returnCode === 'NOT_FOUND' || /NOT_?FOUND/i.test(err.message)) return { STATUS: 'NOTFOUND' };
    throw err;
  }
}

// TransactionStatus → Ergebnis. RESERVED gilt als bezahlt: die Zahlung ist bestätigt; bei automatischer
// Abrechnung folgt BILLED von selbst, bei manueller rechnet der Händler im mPAY24-Portal ab.
const STATE = {
  BILLED: 'paid', RESERVED: 'paid', CREDITED: 'paid',
  SUSPENDED: 'processing', VALIDATE: 'processing', VALIDATED: 'processing', CALLBACK: 'processing', REDIRECTED: 'open',
  NOTFOUND: 'open', ERROR: 'failed', FAILED: 'failed', REVERSED: 'cancelled', WITHDRAWN: 'cancelled',
  RESERVED_REVERSAL: 'failed', BILLED_REVERSAL: 'failed', CREDITED_REVERSAL: 'failed',
};

const adapter = {
  key: 'mpay24',
  label: 'mPAY24',
  hint: 'Kreditkarte, EPS und weitere Zahlungsarten',
  isConfigured: (mode) => !!(creds(mode).merchantId && creds(mode).password),
  setup: 'MPAY24_MERCHANT_ID_TEST / _LIVE und MPAY24_SOAP_PASSWORD_TEST / _LIVE in .env. Noch nicht mit einem Testkonto geprüft.',

  async createCheckout({ payment, booking, description, returnUrl, cancelUrl, webhookUrl }) {
    const tid = tidOf(payment);
    const name = `${booking.first_name || ''} ${booking.last_name || ''}`.trim().slice(0, 50);
    const lang = LANGS[String(booking.lang || 'de').toLowerCase()] || 'DE';
    const order = `<?xml version="1.0" encoding="UTF-8"?><Order>`
      + `<UserField>${esc(booking.number)}</UserField>`
      + `<Tid>${esc(tid)}</Tid>`
      + `<TemplateSet Language="${lang}" CSSName="MODERN"/>`
      + `<ShoppingCart><Description>${esc(String(description || booking.number).slice(0, 200))}</Description></ShoppingCart>`
      + `<Price>${decimal(payment.amount_cents)}</Price>`
      + `<Currency>${esc(payment.currency)}</Currency>`
      + (name && booking.email ? `<BillingAddr Mode="ReadOnly"><Name>${esc(name)}</Name><Email>${esc(String(booking.email).slice(0, 64))}</Email></BillingAddr>` : '')
      + `<URL><Success>${esc(returnUrl)}</Success><Error>${esc(returnUrl)}</Error>`
      + (webhookUrl && !isLocal(webhookUrl) ? `<Confirmation>${esc(webhookUrl)}</Confirmation>` : '')
      + `<Cancel>${esc(cancelUrl)}</Cancel></URL>`
      + `</Order>`;
    const xml = await soap(payment.mode, 'SelectPayment', `<mdxi>${esc(order)}</mdxi>`);
    const url = tag(xml, 'location');
    if (!url) throw new Error('mPAY24 SelectPayment: keine Adresse der Bezahlseite erhalten');
    return { ref: tid, url };
  },

  async fetchStatus(payment) {
    const t = await transaction(payment);
    const state = String(t.STATUS || 'NOTFOUND').toUpperCase();
    const status = STATE[state] || 'open';
    const cents = t.PRICE != null && t.PRICE !== '' ? Number(t.PRICE) : null;
    return {
      status, providerStatus: state, paymentId: t.MPAYTID || payment.provider_payment_id || null,
      amountCents: status === 'paid' && Number.isFinite(cents) ? cents : null,
      currency: status === 'paid' ? t.CURRENCY || null : null,
    };
  },

  /** Abgerechnet: Gutschrift (ManualCredit); nur reserviert: Reservierung aufheben (ManualReverse, nur ganz) */
  async refund(payment, amountCents) {
    const t = await transaction(payment);
    const mpayTid = t.MPAYTID || payment.provider_payment_id;
    if (!mpayTid) throw Object.assign(new Error('Zahlung bei mPAY24 nicht gefunden'), { permanent: true });
    const state = String(t.STATUS || '').toUpperCase();
    if (state === 'RESERVED') {
      const reserved = Number(t.PRICE);
      if (Number.isFinite(reserved) && amountCents < reserved) {
        throw Object.assign(new Error('Die Zahlung ist bei mPAY24 nur reserviert, noch nicht abgerechnet: Erstatten geht dann nur ganz (Reservierung aufheben). Teilbeträge erst nach der Abrechnung.'), { permanent: true });
      }
      await soap(payment.mode, 'ManualReverse', `<mpayTID>${esc(mpayTid)}</mpayTID>`);
      return { ref: `reverse_${mpayTid}`, status: 'done' };
    }
    if (state !== 'BILLED') throw Object.assign(new Error(`Erstatten nicht möglich, Zahlung bei mPAY24 im Zustand ${state || 'unbekannt'}.`), { permanent: true });
    await soap(payment.mode, 'ManualCredit', `<mpayTID>${esc(mpayTid)}</mpayTID><amount>${Math.round(amountCents)}</amount>`);
    return { ref: `credit_${mpayTid}`, status: 'done' };
  },

  /** Benachrichtigung per GET (Parameter in der Adresse): TID = unsere Kennung */
  async webhookRef(req) {
    const q = { ...(req.body || {}), ...(req.query || {}) };
    const tid = q.TID || q.tid;
    return typeof tid === 'string' && /^[0-9a-f]{32}$/i.test(tid) ? tid.toLowerCase() : null;
  },
};

module.exports = providerModule({
  name: 'payments-mpay24',
  label: 'mPAY24',
  description: 'Bezahlen über die mPAY24-Bezahlseite (Unzer Austria). Händler-ID und SOAP-Passwort in .env, Test oder Produktiv umschaltbar. Noch mit Testkonto prüfen.',
  adapter,
});
