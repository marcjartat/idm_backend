const repo = require('./bookings.repository');
const service = require('./bookings.service');
const db = require('../../db/pool');
const i18n = require('../../lib/i18n');
const time = require('../../lib/time');

// Buchungen als Positionen eines Auftrags (orders/kinds.js): was Rechnung, Zahlung, Gutscheine und Nachrichten wissen müssen

const STATES = {
  received: 'open', requested: 'open', waitlisted: 'open', pending: 'waiting', expired: 'waiting', confirmed: 'fixed', declined: 'ended', cancelled: 'ended',
};

/** pages: { renderAdminBooking, renderBookingPage } aus bookings.routes */
module.exports = (pages) => ({
  kind: 'booking', module: 'bookings', label: 'Buchung',
  area: 'bookings', plural: 'Termine', listUrl: '/admin/bookings', create: { href: '/admin/bookings/neu', label: '+ Buchung anlegen' },
  states: STATES, table: 'bookings', inactive: ['cancelled', 'declined', 'expired'],

  async load(id, { conn, lang }) {
    const b = await repo.findById(id, conn);
    if (!b) return null;
    let title = b.event_title;
    let statusText = service.STATUSES[b.status] || b.status;
    if (lang && lang !== i18n.MAIN) {
      const ev = (await require('../events/events.service').tr.forLang([b.event_id], lang))[b.event_id];
      if (ev && ev.title) title = ev.title;
      statusText = i18n.t(lang, `booking.status.${b.status}`);
    }
    return {
      title, when: b.first_date ? time.formatDateRange(b.first_date, b.last_date, lang) : null, from: b.first_date, to: b.last_date, status: b.status, status_text: statusText, state: STATES[b.status],
      hold_until: b.status === 'pending' ? b.hold_until : null,
    };
  },
  lines: (id, conn) => repo.itemsFor(id, conn),
  async describe(ids) {
    const [rows] = await db.query(
      `SELECT b.id, b.status, b.quantity, e.title, DATE_FORMAT(o.first_date, '%Y-%m-%d') AS first_date, DATE_FORMAT(o.last_date, '%Y-%m-%d') AS last_date,
         (SELECT COALESCE(-SUM(i.total_cents), 0) FROM booking_items i WHERE i.booking_id = b.id AND i.kind = 'discount') AS discount_cents
       FROM bookings b JOIN events e ON e.id = b.event_id LEFT JOIN event_occurrences o ON o.id = b.occurrence_id WHERE b.id IN (?)`, [ids]);
    return Object.fromEntries(rows.map((r) => [r.id, {
      title: r.title, status: r.status, status_text: service.STATUSES[r.status] || r.status, discount_cents: Number(r.discount_cents),
      detail: `${r.first_date ? time.formatDateRange(r.first_date, r.last_date) : 'ohne Termin'}, ${r.quantity} ${r.quantity === 1 ? 'Person' : 'Personen'}`,
    }]));
  },

  adminUrl: (id) => `/admin/bookings/${id}`,
  renderAdmin(req, res, id, opts) {
    req.params.id = id;
    return pages.renderAdminBooking(req, res, opts);
  },
  pagePath: (token) => `/buchung/${token}`,
  pageUrl: service.pageUrl,
  renderPublic: pages.renderBookingPage,

  payable: async (id) => service.onlinePayable(await service.getOr404(id)),
  hold: service.holdForPayment,
  invoiceable: async (id) => service.invoiceable(await service.getOr404(id)),
  toInvoice: service.toInvoice,
  markPaid: service.markPaid,
  ...require('./booking-addons').kind,
  cart: require('./booking-cart').cart,
  flow: require('./booking-cart').flow,
});
