// Termine im Warenkorb (orders/cart.js) und Schritte an einer Buchung in einem Auftrag mit mehreren Positionen (orders/flow.js)
const i18n = require('../../lib/i18n');
const events = require('../../lib/events');
const time = require('../../lib/time');
const { HttpError, ValidationError } = require('../../lib/errors');
const addons = require('../orders/addons');
const repo = require('./bookings.repository');
const service = require('./bookings.service');
const addonCtx = require('./booking-addons');

/** Position und gemeinsame Angaben zu dem, was POST /api/occurrences/:id/bookings erwartet. Was die Person zur Teilnahme angibt, steht in pos.booker */
const merged = (pos, common) => ({ ...pos, ...common, booker: { ...(common.booker || {}), ...pick(pos.booker) } });
const pick = (b) => { const o = b && typeof b === 'object' && !Array.isArray(b) ? { ...b } : {}; for (const k of ['first_name', 'last_name', 'email', 'phone', 'company', 'street', 'postal_code', 'city', 'country', 'vat_id', 'salutation']) delete o[k]; return o; };

const cart = {
  reviewBinds: true,

  async prepare(pos, { lang, common, files, ip }) {
    const T = (key, vars) => i18n.t(lang, key, vars);
    const json = merged(pos, { ...common, payment: 'invoice', privacy_accepted: true, terms_accepted: true });
    let p;
    try {
      p = await service.prepare(pos.ref, service.bodyFromJson(json), { json, files, lang, ip, voucher: false, draft: true });
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return { state: 'unavailable', title: null, reasons: [T('cart.gone')] };
      throw err;
    }
    const { ctx } = p;
    const o = ctx.occurrence;
    const tr = (await require('../events/events.service').tr.forLang([o.event_id], lang))[o.event_id];
    const base = { title: (tr && tr.title) || o.event_title || o.title, when: time.formatDateRange(o.first_date, o.last_date, lang) };
    if (p.closed) return { ...base, state: 'unavailable', reasons: [p.closed] };
    const { payment, ...errors } = p.errors;
    const cents = p.items.some((it) => it.total_cents == null) ? null : p.items.reduce((s, it) => s + it.total_cents, 0);
    const waitlist = ctx.availability.state === 'waitlist';
    const review = !ctx.isRequest && !waitlist && ctx.needsApproval;
    const external = ctx.pricing.mode === 'external';
    return {
      ...base, errors, cents: external ? null : cents, external, quantity: p.r.quantity,
      state: ctx.isRequest || review ? 'request' : waitlist ? 'waitlist' : 'direct', binding: review, reasons: review ? [T('cart.review')] : [],
      lines: external ? [] : [...p.items.map((it) => ({ label: it.persons > 1 ? `${it.persons} × ${it.label}` : it.label, total_cents: it.total_cents, tax_rate: it.tax_rate, addon: it.kind === 'addon' })),
        ...p.extra.filter((r) => r.status !== 'active').map((r) => ({ label: addons.quantityText(r), total_cents: null, tax_rate: null, addon: true }))],
      // Außerhalb abgerechnet oder Preis noch offen: gehört nicht in den Auftrag, der gemeinsam bezahlt wird
      apart: external || cents == null, pay: cents > 0 && !external ? (!ctx.payment ? 'invoice' : ctx.payment.invoice ? 'both' : 'online') : null,
      address: ctx.pricing.mode === 'prices' || (ctx.extraPaid && p.r.addons.sum > 0),
      needs: { event_occurrences: [o.id], products: addons.productIds(p.extra) }, eventId: o.event_id,
      data: { p, pos, payment: ctx.payment, files },
    };
  },

  async place(conn, x, { orderId, status, hold_until, source }) {
    const r = await service.place(conn, x.data.p, { source, into: { orderId, status, hold_until } });
    return r.id;
  },

  /** Mit eigenem Auftrag: Anfrage, Freigabe, Warteliste, außerhalb abgerechnet. review: erst nach Freigabe, obwohl direkt buchbar */
  async own(x, { lang, source, common, ip, review, provider, solo = false }) {
    const pay = x.data.payment;
    // Bezahlt wird erst nach der Zusage: auf Rechnung, sonst mit dem gewählten Anbieter
    const payment = solo && !review ? common.payment : !pay || pay.invoice || review ? 'invoice' : ((pay.online.find((p) => p.key === provider) || pay.online[0]).key);
    const json = merged(x.data.pos, { ...common, payment, message: x.data.pos.message || common.message });
    const r = await service.create(x.data.pos.ref, service.bodyFromJson(json), { source, json, files: x.data.files.map((f) => ({ ...f })), lang, ip, cart: !solo, review });
    return { orderId: r.id, token: r.token };
  },

  /** Rabattcode auf die Preiszeilen dieser Buchung → Rabatt in Cent */
  discount(x, voucher, lang) {
    const vs = require('../vouchers/vouchers.service');
    const before = vs.grossOf(x.data.p.items);
    x.data.p.items = vs.applyDiscount(x.data.p.items, voucher, lang, { ignoreMin: true });
    const lines = x.data.p.items.filter((it) => it.kind === 'discount');
    const cents = -lines.reduce((s, it) => s + it.total_cents, 0);
    x.cents = before - cents;
    x.lines.push(...lines.map((it) => ({ label: it.label, total_cents: it.total_cents, tax_rate: it.tax_rate })));
    return cents;
  },
};

const flow = {
  async needs(id) {
    const b = await service.getOr404(id);
    return { event_occurrences: [b.occurrence_id], products: addons.productIds(await addons.active(id)) };
  },
  async take(conn, id, { status, hold_until, force = false }) {
    const b = await repo.findById(id, conn);
    const holding = b.status === 'pending' && b.hold_until && new Date(b.hold_until) > new Date();
    if (!force) {
      const counts = (await repo.seatCounts([b.occurrence_id], conn))[b.occurrence_id];
      const left = b.capacity ? b.capacity - (counts.taken - (holding ? b.quantity : 0)) : Infinity;
      if (b.quantity > left) throw new ValidationError({ payment: i18n.t(b.lang, 'booking.err.no_seats_pay') });
      if (!holding) await addons.check(conn, { itemId: id, rows: await addons.active(id, conn), periods: (await addonCtx.kind.periods([id], null, conn))[id], lang: b.lang });
    }
    await repo.update(conn, id, { status, hold_until, cancelled_at: null, confirmed_at: status === 'confirmed' ? new Date() : null }, null);
  },
  async set(conn, id, status, { userId = null } = {}) {
    await repo.lockBooking(conn, id);
    await repo.update(conn, id, { status, hold_until: null, ...(status === 'confirmed' ? { confirmed_at: new Date(), cancelled_at: null } : status === 'cancelled' ? { cancelled_at: new Date() } : {}) }, userId);
  },
  async announce(id, status, { from, via = null, notify = true, userId = null, source = null, ...more }) {
    const e = { id, notify, userId, cart: true };
    if (!from) await events.emit('booking.created', { ...e, status, source });
    else if (status === 'confirmed') await events.emit('booking.confirmed', { ...e, from, via });
    else if (status === 'expired') await events.emit('booking.expired', e);
    else if (status === 'cancelled') await events.emit('booking.cancelled', { ...e, from, ...more });
  },
};

module.exports = { cart, flow };
