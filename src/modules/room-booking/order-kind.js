// Räume als Positionen eines Auftrags (orders/kinds.js): was Rechnung, Zahlung und Listen darüber wissen müssen
const i18n = require('../../lib/i18n');
const requests = require('./requests.service');
const booking = require('./booking.service');
const prices = require('./prices');
const addons = require('../orders/addons');

const STATES = { requested: 'open', pending: 'waiting', expired: 'waiting', confirmed: 'fixed', declined: 'ended', cancelled: 'ended' };

const one = async (id, conn, lang) => (await requests.find({ id, lang: lang || i18n.MAIN, ...(conn ? { conn } : {}) }))[0];

/** Die Preiszeilen von damals oder eine zum vereinbarten Preis, in der Sprache des Auftrags. Menge: Tage bzw. Personen × Tage */
async function roomLines(id, conn) {
  const { lang } = await one(id, conn);
  const r = await one(id, conn, i18n.pick(lang));
  const lines = await prices.linesOf(id, conn);
  if (lines.length && lines.reduce((s, l) => s + l.total_cents, 0) === r.price_cents) {
    return lines.map((l) => {
      const whole = l.unit !== 'hour' && Number.isInteger(l.quantity);
      return { label: `${r.target.name}, ${r.when}: ${l.label}`, price_group_label: r.price_group_label, unit: whole ? 'piece' : 'flat', quantity: 1, persons: whole ? l.quantity : 1, total_cents: l.total_cents, tax_rate: l.tax_rate };
    });
  }
  return [{ label: `${r.target.name}, ${r.when}`, unit: 'flat', quantity: 1, persons: 1, total_cents: r.price_cents, tax_rate: r.tax_rate }];
}

/** pages: { renderShow, renderPublic } aus requests.routes */
module.exports = (pages) => ({
  kind: 'room', module: 'room-booking', area: 'rooms', label: 'Raum', plural: 'Räume',
  listUrl: '/admin/rooms/requests', create: { href: '/admin/rooms/requests/find', label: '+ Raum eintragen' },
  states: STATES, table: 'room_bookings', inactive: ['cancelled', 'declined', 'expired'],
  payTexts: { held: 'room.pay.held', expired: 'room.pay.expired' },

  async load(id, { conn, lang }) {
    const r = await one(id, conn, lang);
    return r ? {
      title: r.target.name, when: r.when, reply: r.reply, from: r.first_date, to: r.last_date, status: r.status, state: STATES[r.status], hold_until: r.status === 'pending' ? r.hold_until : null,
      status_text: lang && lang !== i18n.MAIN ? i18n.t(lang, `room.status.${r.status}`) : requests.statusText(r),
    } : null;
  },
  /** Raum, danach die Zusätze */
  async lines(id, conn) {
    return [...await roomLines(id, conn), ...(await addons.active(id, conn)).map((r) => addons.line(r))];
  },
  async describe(ids) {
    return Object.fromEntries((await requests.find({ id: ids })).map((r) => [r.id, { title: r.target.name, status: r.status, status_text: requests.statusText(r), detail: r.when }]));
  },

  adminUrl: (id) => `/admin/rooms/requests/${id}`,
  renderAdmin(req, res, id, opts) {
    req.params.id = id;
    return pages.renderShow(req, res, opts);
  },
  pagePath: (token) => `/raumanfrage/${token}`,
  pageUrl: requests.pageUrl,
  renderPublic: pages.renderPublic,

  payable: booking.payable,
  hold: booking.hold,
  invoiceable: booking.invoiceable,
  toInvoice: booking.toInvoice,
  markPaid: booking.markPaid,
  ...require('./room-addons').kind,
  cart: require('./room-cart').cart,
  flow: require('./room-cart').flow,
});
