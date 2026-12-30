// Räume direkt buchen, online bezahlen und selbst stornieren. Ob ein Raum direkt buchbar ist, steht in seinen Regeln (rules.js).
// Ist der Raum im Zeitraum frei, gilt die Buchung sofort bzw. mit der Zahlung. Belegt: gar nicht. Alles, was jemand ansehen sollte
// (Zugang, Lärm, Zeiten, Größe, kein Preis): nur auf Anfrage.
const config = require('../../config');
const db = require('../../db/pool');
const { withTransaction } = require('../../db/pool');
const events = require('../../lib/events');
const i18n = require('../../lib/i18n');
const modules = require('../../lib/modules');
const { text } = require('../../lib/input');
const { ValidationError } = require('../../lib/errors');
const { paymentProviders, holdUntil, overLimit, limitNote } = require('../orders/amounts');
const site = require('../site-content/site-content.service');
const requests = require('./requests.service');
const occupancy = require('./occupancy.service');
const rules = require('./rules');
const prices = require('./prices');
const { withRooms } = require('./lock');
const crypto = require('crypto');
const addons = require('../orders/addons');
const ordersRepo = require('../orders/orders.repository');
const flow = require('../orders/flow');
const roomAddons = require('./room-addons');

const termsUrl = async (lang) => (await site.linkUrl('terms', lang)) || config.booking.termsUrl;

/** → { state: direct | request | unavailable, reasons: [Text], price_cents, quote }. v: aus readSpan; group: Preisgruppe */
async function evaluate(t, v, lang, group = null) {
  const quote = prices.quote(t.pricing, v, { group, lang });
  const price = quote.cents;
  const out = (state, reasons = []) => ({ state, reasons, price_cents: price, quote });
  if (!rules.isDirect(t)) return out('request'); // sagt nichts über die Belegung
  const free = await occupancy.availability({ ...v, id: 'neu', target: t, first_name: '', last_name: '', number: '', when: '' }, t.rules.buffer_minutes);
  if (free === 'busy') return out('unavailable');
  const reasons = [...rules.obstacles(t, v, price, lang, quote), ...(free === 'check' ? [i18n.t(lang, 'room.why.check')] : [])];
  return out(reasons.length ? 'request' : 'direct', reasons);
}

/** Betrag über der Grenze für Online-Zahlung (wo es sie gäbe) → { max, over } oder null */
const over = (t, cents) => (['online', 'both'].includes(t.rules.payment_options) && cents > 0 ? overLimit(cents) : null);

/** Wahl beim Buchen, wie bei Terminen: { invoice, online: [{ key, label }] } oder null (nichts zu wählen bzw. außerhalb abgerechnet) */
function paymentFor(t, cents) {
  const pay = cents === 0 || over(t, cents) ? null : rules.payChoices(t.rules.payment_options);
  return pay && pay.online.length ? pay : null;
}

/** Zeitraum prüfen, ohne etwas anzulegen */
async function check(targetId, body, lang, json = null) {
  const t = await requests.targetOr404(targetId, lang);
  const { v, errors } = requests.readSpan(body, { lang });
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const e = await evaluate(t, v, lang, text(body.price_group));
  const offer = e.state === 'unavailable' ? null : await roomAddons.offer(t, v, { lang });
  const picked = roomAddons.choose(offer, { ...body }, json, { persons: v.persons, group: e.quote.group && e.quote.group.key });
  const total = e.price_cents == null ? null : e.price_cents + picked.sum;
  const limit = e.state === 'direct' ? over(t, total) : null;
  if (limit && limit.over === 'request') { e.state = 'request'; e.reasons = [limitNote(limit, lang)]; }
  const pay = e.state === 'direct' ? paymentFor(t, total) : null;
  return {
    // Zusätze mit Preisen und Bestand für diesen Zeitraum; error: was an der Auswahl (addons) nicht passt; total: Raum und Zusätze
    addons: offer ? { ...addons.api(offer, lang), sum_cents: picked.sum, error: Object.values(picked.errors).join(' ') || null } : null,
    total: { cents: total, currency: config.currency, text: requests.priceLine({ price_cents: total }, lang),
      tax_text: prices.taxText(total, [...(e.price_cents ? e.quote.lines.map((l) => l.tax_rate) : []), ...picked.rows.filter((r) => r.status === 'active' && r.total_cents).map((r) => r.tax_rate)], lang) },
    state: e.state, text: i18n.t(lang, `room.state.${e.state}`), reasons: e.reasons, when_text: requests.spanText(v, lang),
    price: { cents: e.price_cents, currency: config.currency, text: requests.priceLine(e, lang), tax_text: prices.taxText(e.price_cents, e.quote.lines.map((l) => l.tax_rate), lang), final: e.state === 'direct', group: e.quote.group && e.quote.group.key,
      lines: e.quote.lines.map((l) => ({ label: l.label, quantity: l.quantity, unit: l.unit, amount_cents: l.amount_cents, total_cents: l.total_cents, total_text: requests.money(l.total_cents, lang), tax_rate: l.tax_rate })) },
    // Für den Fall, dass sich das Ergebnis seit dem letzten Prüfen geändert hat; das kann nur das Frontend vergleichen
    changed_text: i18n.t(lang, 'room.changed'),
    // Mehr als eine: Auswahl anbieten und als price_group mitschicken
    price_group_label: i18n.t(lang, 'room.price_group'),
    price_groups: e.quote.options.map((o) => ({ key: o.key, label: o.label, cents: o.cents, text: requests.money(o.cents, lang) })),
    payment: pay ? { invoice: pay.invoice, online: pay.online.map((p) => ({ key: p.key, label: p.label, hint: p.hint || null })) } : null,
    // Hinweis statt der Wahl: Betrag über der Grenze für Online-Zahlung, nur auf Rechnung
    payment_note: limit && limit.over === 'invoice' ? limitNote(limit, lang) : null,
    address_required: e.state === 'direct' && needsAddress(t, total),
  };
}

const needsAddress = (t, cents) => t.rules.payment_options !== 'external' && cents !== 0;

/** Direkt buchen → { id, token, number, status } */
async function create(targetId, body, { lang, source, json = null, cart = false }) {
  lang = i18n.pick(lang);
  const T = (key) => i18n.t(lang, key);
  const t = await requests.targetOr404(targetId, lang);
  if (text(body.bk_hp)) throw new ValidationError({ booking: T('booking.err.rejected') }); // Falle für Bots
  if (!rules.isDirect(t)) throw new ValidationError({ booking: T('room.state.request') });
  const [privacy, terms] = await Promise.all([requests.privacyUrl(lang), termsUrl(lang)]);
  const span = requests.readSpan(body, { lang });
  const quote = Object.keys(span.errors).length ? null : prices.quote(t.pricing, span.v, { group: text(body.price_group), lang });
  const picked = quote ? roomAddons.choose(await roomAddons.offer(t, span.v, { lang }), body, json, { persons: span.v.persons, group: quote.group && quote.group.key }) : addons.NONE;
  const cents = quote && quote.cents != null ? quote.cents + picked.sum : null;
  const { v, errors } = requests.read(body, { lang, privacy, address: needsAddress(t, cents) });
  Object.assign(errors, picked.errors);
  if (terms && body.terms !== '1') errors.terms = T('room.err.terms');
  if (quote && (text(body.price_group) ? quote.options.length && !quote.group : quote.options.length > 1)) errors.price_group = T('room.err.price_group');
  const limit = over(t, cents);
  if (limit && limit.over === 'request') throw new ValidationError({ booking: [T('room.state.request'), limitNote(limit, lang)].join(' ') });
  const pay = paymentFor(t, cents);
  const provider = readPayment(pay, body.payment, errors, T);
  if (Object.keys(errors).length) throw new ValidationError(errors);

  const external = t.rules.payment_options === 'external';
  const online = !!provider && cents > 0;
  const status = online ? 'pending' : 'confirmed';
  const id = crypto.randomUUID();
  const r = await addons.inLine(picked.rows, () => withRooms(t.ids, async (conn) => {
    await addons.lock(conn, picked.rows);
    const e = await evaluate(t, v, lang, quote.group && quote.group.key);
    if (e.state !== 'direct') throw new ValidationError({ booking: [T(`room.state.${e.state}`), ...e.reasons].join(' ') });
    await roomAddons.claim(conn, { ...v, id, target: t }, picked.rows, { lang });
    return requests.insert(conn, t, {
      ...v, kind: 'booking', status, ...requests.quoted(quote), payment_options: limit ? 'invoice' : rules.usablePayment(t.rules.payment_options),
      hold_until: online ? holdUntil() : null, decided_at: online ? null : new Date(),
      payment_method: external ? 'external' : online ? 'online' : 'invoice', payment_provider: online ? provider : null, payment_status: !external && cents > 0 ? 'open' : 'none',
      privacy_accepted_at: privacy ? new Date() : null, terms_accepted_at: terms ? new Date() : null,
    }, { lang, source, id, extra: picked.rows });
  }));
  if (!online) await announce(r.id, cart ? { cart: true } : {});
  return { ...r, status };
}

function readPayment(pay, raw, errors, T) {
  if (!pay) return null;
  const key = text(raw);
  if (key === 'invoice' && pay.invoice) return null;
  if (pay.online.some((p) => p.key === key)) return key;
  if (!key && !pay.invoice && pay.online.length === 1) return pay.online[0].key;
  errors.payment = T('booking.err.payment');
  return null;
}

/** Direktbuchung ist fest: Mails, Rechnung */
async function announce(id, more = {}) {
  const r = await requests.getOr404(id);
  await events.emit('room.booked', { id, ...more });
  await events.emit('order.confirmed', { id: r.order_id, itemId: id, notify: true, userId: null, ...more });
}

/* ---------- Online-Zahlung (für das Modul payments, über order-kind) ---------- */

/** Lässt sich das jetzt online bezahlen? → Anbieter oder null */
async function payable(id) {
  const r = await requests.getOr404(id);
  if (!(r.total_cents > 0) || r.payment_status !== 'open' || !['online', 'both'].includes(r.payment_options)) return null;
  if (!['pending', 'expired', 'confirmed'].includes(r.status)) return null;
  if (r.status === 'expired' && await occupancy.startOf(r) < new Date()) return null;
  if (r.payment_method !== 'online' && overLimit(r.total_cents)) return null; // über der Grenze nur, wenn schon gewählt
  const list = paymentProviders();
  return list.length ? list : null;
}

/** Vor einem Zahlungsversuch: Raum (wieder) halten, wenn er noch frei ist. Zugesagtes bleibt, wie es ist */
async function hold(id, provider, { byInvoice = false } = {}) {
  const r = await requests.getOr404(id);
  const T = (key) => i18n.t(r.lang, key);
  const paying = { payment_method: 'online', payment_provider: provider };
  const next = byInvoice ? { payment_method: 'invoice', payment_provider: null, status: 'confirmed', hold_until: null, decided_at: new Date() } : { ...paying, status: 'pending', hold_until: holdUntil() };
  if (r.status === 'confirmed' && !byInvoice) return withTransaction((conn) => requests.update(conn, id, paying, null));
  const extra = await addons.active(id);
  return addons.inLine(extra, () => withRooms(r.target.ids, async (conn) => {
    await addons.lock(conn, extra);
    await roomAddons.claim(conn, r, extra, { lang: r.lang }).catch((err) => { throw err instanceof ValidationError ? new ValidationError({ payment: err.errors.addons }) : err; });
    if (await occupancy.availability(r, r.target.rules.buffer_minutes) === 'busy') throw new ValidationError({ payment: T('room.err.busy_pay') });
    if (!await requests.update(conn, id, next, null, ['pending', 'expired'])) throw new ValidationError({ payment: T('booking.err.not_payable') });
  }));
}

/** Darf statt der offenen Online-Zahlung auf Rechnung gewechselt werden? */
async function invoiceable(id) {
  const r = await requests.getOr404(id);
  return ['pending', 'expired'].includes(r.status) && r.payment_options === 'both' && r.total_cents > 0 && await occupancy.startOf(r) > new Date();
}

async function toInvoice(id) {
  await hold(id, null, { byInvoice: true });
  await announce(id);
}

/** Geld ist da: Wartendes und Verfallenes wird fest, auch wenn der Raum inzwischen belegt ist (Hinweis in der Verwaltung) */
async function markPaid(id, { provider = null } = {}) {
  const r = await requests.getOr404(id);
  const waiting = ['pending', 'expired'];
  if (r.payment_status === 'paid' && !waiting.includes(r.status)) return;
  const paid = { payment_status: 'paid', paid_at: new Date(), ...(provider ? { payment_method: 'online', payment_provider: provider } : {}) };
  const booked = await withTransaction(async (conn) => {
    if (await requests.update(conn, id, { ...paid, status: 'confirmed', hold_until: null, decided_at: new Date() }, null, waiting)) return true;
    await requests.update(conn, id, paid, null);
    return false;
  });
  if (booked) await announce(id);
  else if (r.status === 'confirmed' && r.payment_options === 'online') await requests.emitFixed(await requests.getOr404(id), { notify: true, userId: null });
}

/** Aufgabe: nicht Bezahltes verfallen lassen, der Raum ist wieder frei */
async function expireHolds() {
  if (!modules.isEnabled('room-booking')) return;
  await db.query(`UPDATE room_bookings r ${ordersRepo.join('r')} SET r.status = 'expired', r.hold_until = NULL WHERE r.status = 'pending' AND r.hold_until < ? AND od.pay_options IS NULL`, [new Date()]);
}

/** Zahlungsstatus von Hand (Überweisung). Bei „nur online“ entsteht mit „bezahlt“ die Rechnung */
async function setPayment(id, status, user) {
  const r = await requests.getOr404(id);
  if (flow.isManaged(r)) return flow.setPayment(r.order_id, status, user);
  const from = { paid: ['open', 'refunded'], open: ['paid', 'refunded'], refunded: ['paid'] }[status];
  if (!from || r.status !== 'confirmed' || !(r.total_cents > 0) || !from.includes(r.payment_status)) throw new ValidationError({ payment: 'Der Zahlungsstatus lässt sich so nicht ändern. Bitte neu ansehen.' });
  await withTransaction((conn) => requests.update(conn, id, { payment_status: status, paid_at: status === 'paid' ? new Date() : null }, user.id));
  if (status === 'paid' && r.payment_options === 'online') await requests.emitFixed(await requests.getOr404(id), { notify: true, userId: user.id });
}

/* ---------- Selbst stornieren ---------- */

const DAY = 86400000;

/** Was Kund:innen jetzt selbst tun dürfen → { can_cancel, until (Frist bei Zugesagtem) oder null } */
async function manageState(r) {
  const { manage_cancel: allowed, manage_days: days } = r.target.rules;
  if (!allowed || !['requested', 'confirmed'].includes(r.status)) return { can_cancel: false, until: null };
  if (r.status === 'requested') return { can_cancel: true, until: null };
  const until = new Date((await occupancy.startOf(r)).getTime() - days * DAY);
  return { can_cancel: new Date() < until, until };
}

/** Über den geheimen Link: Anfrage zurückziehen oder Buchung ohne Gebühr stornieren, online Bezahltes wird erstattet */
async function cancelByCustomer(token, lang) {
  const r = await requests.byToken(token, lang);
  if (!(await manageState(r)).can_cancel) throw new ValidationError({ cancel: i18n.t(r.useLang, 'manage.err.not_allowed') });
  if (flow.isManaged(r)) return flow.cancel(r.order_id, r.id, { by: 'booker' });
  await requests.cancelIn(r, { status: 'cancelled', reply: null, decided_at: new Date() }, {}, null, 'booker');
  await events.emit('room.decided', { id: r.id, status: 'cancelled', notify: true, userId: null, by: 'booker', from: r.status });
  await events.emit('order.cancelled', { id: r.order_id, itemId: r.id, notify: true, userId: null });
}

module.exports = { evaluate, needsAddress, termsUrl, check, create, payable, hold, invoiceable, toInvoice, markPaid, expireHolds, setPayment, manageState, cancelByCustomer };
