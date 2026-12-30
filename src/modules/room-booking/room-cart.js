// Räume im Warenkorb (orders/cart.js) und Schritte an einem Raum in einem Auftrag mit mehreren Positionen (orders/flow.js)
const crypto = require('crypto');
const i18n = require('../../lib/i18n');
const events = require('../../lib/events');
const { text } = require('../../lib/input');
const { ValidationError } = require('../../lib/errors');
const addons = require('../orders/addons');
const requests = require('./requests.service');
const booking = require('./booking.service');
const occupancy = require('./occupancy.service');
const roomAddons = require('./room-addons');
const prices = require('./prices');
const rules = require('./rules');
const { rootsOf } = require('./lock');

const cart = {
  async prepare(pos, { lang }) {
    const T = (key) => i18n.t(lang, key);
    const { body, json } = requests.bodyFromJson(pos);
    const t = (await requests.targets(lang)).find((x) => x.id === pos.ref);
    if (!t) return { state: 'unavailable', title: null, reasons: [T('cart.gone')] };
    const { v, errors } = requests.readSpan(body, { lang });
    if (Object.keys(errors).length) return { state: null, title: t.name, errors };
    const e = await booking.evaluate(t, v, lang, text(body.price_group));
    const quote = e.quote;
    const picked = e.state === 'unavailable' ? addons.NONE : roomAddons.choose(await roomAddons.offer(t, v, { lang }), body, json, { persons: v.persons, group: quote.group && quote.group.key });
    Object.assign(errors, picked.errors);
    if (text(body.price_group) ? quote.options.length && !quote.group : quote.options.length > 1) errors.price_group = T('room.err.price_group');
    const external = t.rules.payment_options === 'external' && quote.cents !== 0;
    const cents = quote.cents == null ? null : quote.cents + picked.sum;
    return {
      state: e.state, apart: external, external, title: t.name, when: requests.spanText(v, lang), reasons: e.state === 'unavailable' ? [T('room.state.unavailable'), ...e.reasons] : e.reasons, errors, cents,
      lines: [...quote.lines.map((l) => ({ label: l.label, total_cents: l.total_cents, tax_rate: l.tax_rate })), ...picked.rows.map((r) => ({ label: addons.quantityText(r), total_cents: r.status === 'active' ? r.total_cents : null, tax_rate: r.tax_rate, addon: true }))],
      pay: cents > 0 && !external ? rules.usablePayment(t.rules.payment_options) : null, address: booking.needsAddress(t, cents),
      needs: { locations: await rootsOf(t.ids), products: addons.productIds(picked.rows) },
      data: { id: crypto.randomUUID(), t, v, quote, picked, body, json },
    };
  },

  /** Fest bzw. gehalten in den gemeinsamen Auftrag */
  async place(conn, p, { orderId, options, status, hold_until, lang, source }) {
    const { id, t, v, quote, picked } = p.data;
    const e = await booking.evaluate(t, v, lang, quote.group && quote.group.key);
    if (e.state !== 'direct') throw new ValidationError({ booking: [i18n.t(lang, `room.state.${e.state}`), ...e.reasons].join(' ') });
    await roomAddons.claim(conn, { ...v, id, target: t }, picked.rows, { lang });
    await requests.insert(conn, t, {
      ...v, kind: 'booking', status, ...requests.quoted(quote), payment_options: options, hold_until, decided_at: status === 'confirmed' ? new Date() : null,
    }, { lang, source, id, extra: picked.rows, orderId });
    return id;
  },

  /** Mit eigenem Auftrag: Anfrage, oder direkt gebucht und außerhalb abgerechnet. review: Anfrage, obwohl direkt buchbar */
  async own(p, { lang, source, common, review, solo = false }) {
    const { body, json } = requests.bodyFromJson({ ...p.data.json, ...common, requester: common.booker, message: p.data.json.message || common.message });
    const r = await (p.state === 'direct' && !review ? booking : requests).create(p.data.t.id, body, { lang, source, json, cart: !solo });
    return { orderId: r.id, token: r.token };
  },
};

const flow = {
  async needs(id) {
    const r = await requests.getOr404(id);
    return { locations: await rootsOf(r.target.ids), products: addons.productIds(await addons.active(id)) };
  },
  async take(conn, id, { status, hold_until, force = false }) {
    const r = await requests.getOr404(id);
    await roomAddons.claim(conn, r, await addons.active(id, conn), { lang: r.lang, force });
    if (!force && await occupancy.availability(r, r.target.rules.buffer_minutes) === 'busy') throw new ValidationError({ payment: i18n.t(r.lang, 'room.err.busy_pay') });
    await requests.update(conn, id, { status, hold_until, decided_at: status === 'confirmed' ? new Date() : null }, null);
  },
  async set(conn, id, status, { userId = null, reply } = {}) {
    await requests.update(conn, id, { status, hold_until: null, ...(status === 'expired' ? {} : { decided_at: new Date() }), ...(reply !== undefined && status === 'cancelled' ? { reply } : {}) }, userId);
  },
  async announce(id, status, { from, notify = true, userId = null, by }) {
    if (status === 'confirmed') await events.emit('room.booked', { id, cart: true });
    if (status === 'cancelled') await events.emit('room.decided', { id, status, notify, userId, by, from, cart: true });
  },
};

module.exports = { cart, flow };
