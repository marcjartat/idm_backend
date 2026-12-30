// Beträge und Bezahlung eines Auftrags: Bezeichnungen, was zu zahlen ist, Zahlungsanbieter. Ohne Wissen darüber,
// was verkauft wurde. Die Funktionen nehmen einen Auftrag oder eine Zeile, die seine Spalten mitbringt (z. B. eine Buchung).

const config = require('../../config');
const i18n = require('../../lib/i18n');

const PAYMENT_STATUSES = { none: 'nichts zu zahlen', open: 'offen', paid: 'bezahlt', refunded: 'erstattet' };
const PAYMENT_METHODS = { invoice: 'Rechnung (Überweisung)', online: 'Online-Zahlung', voucher: 'Gutschein', external: 'Abrechnung außerhalb' };

/** Noch zu zahlen: Summe minus mit Wertgutschein bezahlt */
const dueOf = (o) => (o.total_cents == null ? null : o.total_cents - (o.voucher_cents || 0));

/**
 * Wie viel einer Stornogebühr vom Wertgutschein einbehalten wird: bei bezahltem Auftrag nur, was das übrige
 * Bezahlte nicht deckt, sonst bis zur Höhe des Gutschein-Anteils.
 */
function voucherFeeShare(o, fee) {
  const v = o.voucher_cents || 0;
  if (!v || !(fee > 0)) return 0;
  if (o.payment_status === 'paid') return Math.max(0, Math.min(v, fee - ((o.total_cents || 0) - v)));
  return Math.min(v, fee);
}

/** Enthaltene USt. je Satz aus den Preiszeilen: [{ rate, gross, tax }] */
function taxBreakdown(items) {
  const by = new Map();
  for (const it of items) {
    if (it.total_cents == null || it.tax_rate == null || !it.total_cents) continue;
    by.set(it.tax_rate, (by.get(it.tax_rate) || 0) + it.total_cents);
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([rate, gross]) => ({ rate, gross, tax: gross - Math.round(gross / (1 + rate / 100)) }));
}

/** Beträge (Positionen, Summe) zeigen? Nicht bei Preisart „Abrechnung außerhalb“: der Preis ist dort nur Information. */
const amountsVisible = (o) => o.payment_method !== 'external';

/*
 * Online-Zahlung: das Modul payments meldet sich hier an (setPaymentHook), sonst kennt es hier niemand.
 * hook: { isEnabled(), providers() → [{ key, label, hint }] (eingerichtete Anbieter), holdMinutes, labelOf(key),
 *         limit() → { max: Cent oder null, over: 'invoice' | 'request' } }
 */
let paymentHook = null;
const setPaymentHook = (h) => { paymentHook = h; };
const paymentProviders = () => (paymentHook && paymentHook.isEnabled() ? paymentHook.providers() : []);
/**
 * Grenze für Online-Zahlung → { max, over } oder null (keine). over: was darüber gilt,
 * invoice = auf Rechnung buchen (auch wo sonst nur online geht), request = nur als Anfrage.
 */
const onlineLimit = () => {
  const l = paymentProviders().length && paymentHook.limit ? paymentHook.limit() : null;
  return l && l.max != null ? l : null;
};
/** Liegt der Betrag über der Grenze? → { max, over } oder null */
const overLimit = (cents) => {
  const l = onlineLimit();
  return l && cents > l.max ? l : null;
};
/** Hinweis dazu für Kund:innen, vorab (Grenze) bzw. zu einem Betrag darüber (exceeded) */
const limitNote = (l, lang, { exceeded = false } = {}) => i18n.t(lang, `pay.limit.${l.over}${exceeded ? '_over' : ''}`, { amount: i18n.money(l.max, config.currency, lang) });
const limitToApi = (l, lang) => (l ? { cents: l.max, over: l.over, note: limitNote(l, lang) } : null);
/** Eingestellte Zahlungsarten (invoice | online | both), soweit sie gerade gehen: ohne Anbieter bleibt die Rechnung */
const usablePayment = (options) => (['online', 'both'].includes(options) && !paymentProviders().length ? 'invoice' : options);
/** Anzeige der Zahlungsart, z. B. „Stripe“ oder „Rechnung (Überweisung)“ */
const paymentLabel = (o) => (o.payment_method === 'online' && o.payment_provider
  ? (paymentHook && paymentHook.labelOf ? paymentHook.labelOf(o.payment_provider) : o.payment_provider)
  : PAYMENT_METHODS[o.payment_method] || o.payment_method);
/** Wie lange etwas für eine Online-Zahlung gehalten wird (Minuten) und bis wann, von jetzt an */
const holdMinutes = () => (paymentHook && paymentHook.holdMinutes) || 30;
const holdUntil = () => new Date(Date.now() + holdMinutes() * 60000);

/**
 * Was ein neuer Zahlungsversuch kostet: zu zahlen, bei einer verfallenen Reservierung abzüglich des Wertgutscheins,
 * der dabei wieder angerechnet wird (soweit noch Guthaben da ist).
 */
async function payableAmount(o) {
  const due = dueOf(o);
  if (!(due > 0) || !o.voucher_id || o.voucher_cents) return due;
  const v = await require('../vouchers/vouchers.service').findById(o.voucher_id);
  return v && v.kind === 'value' && !v.blocked_at ? due - Math.min(Math.max(0, v.balance_cents), due) : due;
}

module.exports = {
  PAYMENT_STATUSES, PAYMENT_METHODS, dueOf, voucherFeeShare, taxBreakdown, amountsVisible,
  setPaymentHook, paymentProviders, paymentLabel, holdMinutes, holdUntil, payableAmount, usablePayment, onlineLimit, overLimit, limitNote, limitToApi,
};
