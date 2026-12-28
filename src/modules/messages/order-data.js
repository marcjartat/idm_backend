const config = require('../../config');
const i18n = require('../../lib/i18n');
const modules = require('../../lib/modules');
const orders = require('../orders/orders.service');

/**
 * Daten eines Auftrags für Vorlagen (render.values), unabhängig davon, was darin steckt: Kunde, Nummer, Bezeichnung,
 * Zeitraum, Preiszeilen, Zahlung. Was nur ein Modul kennt (Teilnehmende, Nachweise …), bleibt leer.
 */
async function orderData(orderId, lang = null) {
  const base = await orders.load(orderId);
  if (!base) return null;
  lang = i18n.pick(lang || base.lang);
  const o = lang === i18n.MAIN ? base : await orders.load(orderId, { lang });
  const items = await orders.lines(o);
  let salutation = null;
  if (o.salutation && modules.isEnabled('salutations')) salutation = (await require('../salutations/salutations.service').byKey(lang)).get(o.salutation) || null;
  const admin = orders.adminUrl(o);
  return {
    generic: true, lang,
    booking: { ...o, event_title: o.title, first_date: o.from, last_date: o.to || o.from, status: o.fixed ? 'confirmed' : 'open', quantity: null },
    items, taxes: orders.taxBreakdown(items), voucher: o.voucher_id ? await require('../vouchers/vouchers.service').forOrder(o) : null,
    participants: [], sessions: [], locations: [], proofs: [], tickets: [], answers: '', salutation,
    statusText: [...new Set(o.items.map((i) => i.status_text).filter(Boolean))].join(', '),
    url: orders.pageUrl(o), adminUrl: admin ? config.publicUrl + admin : null,
  };
}

module.exports = { orderData };
