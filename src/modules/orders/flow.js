// Aufträge, die Zahlung und Storno selbst führen (pay_options gesetzt): aus dem Warenkorb und einzeln verkaufte Produkte.
// Alles, was darin direkt gebucht ist, wird gemeinsam gehalten, bezahlt und fest; einzelne Positionen lassen sich stornieren.
// Was an einer Position zu tun ist, weiß ihr Modul (kinds.js, flow). Aufträge mit einer einzelnen Buchung führt weiterhin deren Modul.
const db = require('../../db/pool');
const { withTransaction } = require('../../db/pool');
const events = require('../../lib/events');
const i18n = require('../../lib/i18n');
const { line } = require('../../lib/line');
const time = require('../../lib/time');
const config = require('../../config');
const { HttpError, ValidationError } = require('../../lib/errors');
const repo = require('./orders.repository');
const kinds = require('./kinds');
const amounts = require('./amounts');
const sections = require('./sections');

const service = () => require('./orders.service');
const vouchers = () => require('../vouchers/vouchers.service');

const isManaged = (order) => !!order && order.pay_options != null;
async function managedAmong(ids) {
  const [rows] = await db.query('SELECT id FROM orders WHERE id IN (?) AND pay_options IS NOT NULL', [ids]);
  return new Set(rows.map((r) => r.id));
}

/* ---------- Sperren ---------- */

// Immer in dieser Reihenfolge, wie auch die Module einzeln: Bestand, Termine, Standorte. Erst danach lesen
const RESOURCES = ['products', 'event_occurrences', 'locations'];
const merge = (list) => Object.fromEntries(RESOURCES.map((t) => [t, [...new Set(list.flatMap((n) => (n && n[t]) || []))].sort()]));

/** fn(conn) in einer gemeinsamen Transaktion, vorher alles gesperrt, worum andere gleichzeitig konkurrieren. needs: Liste aus flow.needs */
const exclusive = (needs, fn) => line('stock', () => line('rooms', () => withTransaction.shared(async (conn) => {
  const all = merge(needs);
  for (const t of RESOURCES) if (all[t].length) await conn.query(`SELECT id FROM \`${t}\` WHERE id IN (?) ORDER BY id FOR UPDATE`, [all[t]]);
  return fn(conn);
})));

const step = (it) => kinds.get(it.kind).flow;

/** Auftrag laden und für die Transaktion sperren */
async function locked(conn, id) {
  await repo.lock(conn, id);
  const order = await service().load(id, { conn });
  if (!order) throw new HttpError(404, 'Auftrag nicht gefunden');
  return order;
}

const waitingItems = (order) => order.items.filter((i) => i.state === 'waiting');
const messagesOf = (err) => Object.values(err.errors).join(' ');

/** Wartende Positionen halten bzw. fest zusagen; Fehler stehen unter key */
async function take(conn, order, v, key = 'payment') {
  for (const it of waitingItems(order)) {
    await step(it).take(conn, it.id, v).catch((err) => { throw err instanceof ValidationError ? new ValidationError({ [key]: `${it.title}: ${messagesOf(err)}` }) : err; });
  }
}

/** Verfallen: Der Wertgutschein wurde zurückgebucht, jetzt wieder anrechnen (soweit Guthaben da ist) → angerechneter Betrag insgesamt */
async function coverAgain(conn, order, userId = null) {
  if (!order.voucher_id || order.voucher_cents || !(order.total_cents > 0)) return order.voucher_cents || 0;
  return vouchers().redeem(conn, order.voucher_id, order.id, order.total_cents, userId);
}

async function announceAll(items, status, ctx) {
  for (const it of items) await step(it).announce(it.id, status, { from: it.status, ...ctx });
}

/* ---------- Bezahlen ---------- */

const allowsOnline = (o) => ['online', 'both'].includes(o.pay_options);

/** → Anbieter oder null */
function payable(order) {
  if (!allowsOnline(order) || order.payment_status !== 'open' || !(amounts.dueOf(order) > 0)) return null;
  if (!service().running(order.items).every((i) => ['waiting', 'fixed'].includes(i.state))) return null;
  // Verfallenes nur, solange es noch nicht begonnen hat
  if (order.waiting && !order.hold_until && order.from && order.from < time.todayIn(config.timezone)) return null;
  if (order.payment_method !== 'online' && amounts.overLimit(amounts.dueOf(order))) return null;
  const list = amounts.paymentProviders();
  return list.length ? list : null;
}

const invoiceable = (order) => order.pay_options === 'both' && order.waiting && amounts.dueOf(order) > 0
  && (!!order.hold_until || !order.from || order.from >= time.todayIn(config.timezone));

const needsOf = async (order) => Promise.all(waitingItems(order).map((it) => step(it).needs(it.id)));

/** Vor einem Zahlungsversuch: alles Wartende (wieder) halten. Schon Zugesagtes bleibt, wie es ist */
async function hold(id, provider) {
  const before = await service().load(id);
  await exclusive(await needsOf(before), async (conn) => {
    const order = await locked(conn, id);
    if (!payable(order)) throw new ValidationError({ payment: i18n.t(order.lang, 'booking.err.not_payable') });
    await take(conn, order, { status: 'pending', hold_until: amounts.holdUntil() });
    await repo.update(conn, id, { payment_method: 'online', payment_provider: provider, voucher_cents: await coverAgain(conn, order) }, null);
  });
}

/** Statt der Online-Zahlung auf Rechnung: gleich fest, wenn (noch) alles frei ist. force: durch das Team, auch ohne freien Platz */
async function toInvoice(id, { user = null, force = false, notify = true } = {}) {
  const before = await service().load(id);
  await exclusive(await needsOf(before), async (conn) => {
    const order = await locked(conn, id);
    if (!order.waiting || (!user && !invoiceable(order))) throw new ValidationError({ payment: i18n.t(user ? i18n.MAIN : order.lang, 'pay.err.no_invoice') });
    await take(conn, order, { status: 'confirmed', hold_until: null, force });
    const cover = await coverAgain(conn, order, user && user.id);
    const covered = order.total_cents - cover <= 0;
    await repo.update(conn, id, {
      voucher_cents: cover, payment_provider: null, payment_method: covered ? 'voucher' : 'invoice', payment_status: covered ? 'paid' : 'open', paid_at: covered ? new Date() : null,
    }, user && user.id);
    await confirmed(order, waitingItems(order), { via: 'invoice', notify, userId: user && user.id });
  });
}

/** Ereignisse, wenn Positionen eines Auftrags fest geworden sind */
async function confirmed(order, items, { via = null, notify = true, userId = null } = {}) {
  await announceAll(items, 'confirmed', { via, notify, userId });
  await events.emit('order.confirmed', { id: order.id, itemId: null, notify, userId, via, cart: true, first: items.length > 0 });
}

/** Geld ist da: Wartendes und Verfallenes wird fest, auch wenn es inzwischen eng ist */
async function markPaid(id, { provider = null, user = null, notify = true } = {}) {
  await withTransaction.shared(async (conn) => {
    const order = await locked(conn, id);
    const items = waitingItems(order);
    if (order.payment_status === 'paid' && !items.length) return;
    for (const it of items) await step(it).set(conn, it.id, 'confirmed', {});
    await repo.update(conn, id, { payment_status: 'paid', paid_at: new Date(), ...(provider ? { payment_method: 'online', payment_provider: provider } : {}) }, user && user.id);
    if (provider && order.items.some((i) => i.ended_at)) {
      const payments = require('../payments/payments.service');
      const extra = (await payments.refundable(id, conn)).total - amounts.dueOf(order);
      if (extra > 0) await payments.onReduce(conn, id, { refund: extra, user });
    }
    // Nur online zahlbar und schon zugesagt: Die Rechnung entsteht erst jetzt
    if (items.length || order.pay_options === 'online') await confirmed(order, items, { via: 'payment', notify, userId: user && user.id });
  });
}

/** Zahlungsstatus von Hand (Überweisung, bar) */
async function setPayment(id, status, user) {
  const order = await service().load(id);
  const from = { paid: ['open', 'refunded'], open: ['paid', 'refunded'], refunded: ['paid'] }[status];
  if (!from || !from.includes(order.payment_status) || !(order.total_cents > 0)) throw new ValidationError({ payment: 'Der Zahlungsstatus lässt sich so nicht ändern. Bitte neu ansehen.' });
  if (status === 'paid') return markPaid(id, { user });
  if (order.waiting) throw new ValidationError({ payment: 'Der Auftrag wartet noch auf die Online-Zahlung.' });
  await withTransaction((conn) => repo.update(conn, id, { payment_status: status, ...(status === 'open' ? { paid_at: null } : {}) }, user.id));
}

/** Aufgabe: nicht Bezahltes verfallen lassen, alles darin ist wieder frei */
async function expireHolds() {
  const due = new Set();
  for (const k of kinds.enabled().filter((x) => x.flow)) {
    const [rows] = await db.query(`SELECT DISTINCT oi.order_id FROM ${k.table} x ${repo.join('x')} WHERE od.pay_options IS NOT NULL AND x.status = 'pending' AND x.hold_until < ? LIMIT 100`, [new Date()]);
    rows.forEach((r) => due.add(r.order_id));
  }
  for (const id of due) {
    await withTransaction.shared(async (conn) => {
      const order = await locked(conn, id);
      // Inzwischen bezahlt oder neu gehalten
      const items = order.items.filter((i) => i.status === 'pending');
      if (!items.length || !order.hold_until || new Date(order.hold_until) >= new Date()) return;
      for (const it of items) await step(it).set(conn, it.id, 'expired', {});
      if (order.voucher_cents > 0) {
        await vouchers().release(conn, order.voucher_id, id, order.voucher_cents, { note: 'Zahlung nicht abgeschlossen' });
        await repo.update(conn, id, { voucher_cents: 0 }, null);
      }
      await announceAll(items, 'expired', {});
      await events.emit('order.expired', { id });
    });
  }
}

/* ---------- Ändern und stornieren ---------- */

/**
 * Der Betrag hat sich geändert (Position storniert, Person storniert, Zusatz geändert), in derselben Transaktion: Wertgutschein,
 * Zahlungsstatus, Rechnung und Erstattung nachziehen. always: auch bei gleichem Betrag (andere Angaben auf der Rechnung). before: der Auftrag davor → { refundOnline, refundManual, opened: jetzt erst etwas zu zahlen }
 */
async function settle(conn, before, { user = null, by = 'admin', note = '', always = false } = {}) {
  const out = { refundOnline: 0, refundManual: 0, opened: false };
  const order = await service().load(before.id, { conn });
  const [oldTotal, newTotal, oldCover] = [before.total_cents, order.total_cents, before.voucher_cents || 0];
  if (oldTotal === newTotal && !always) return out;
  const paid = before.payment_status === 'paid';
  if (['paid', 'refunded'].includes(before.payment_status) && newTotal > (oldTotal || 0)) throw new ValidationError({ addons: 'Schon bezahlt: Ein Aufpreis lässt sich nicht mehr verrechnen. Bitte ohne Berechnung (Preis 0) ergänzen.' });
  const v = {};
  const cover = newTotal == null ? oldCover : Math.min(oldCover, Math.max(0, newTotal));
  if (cover !== oldCover) {
    v.voucher_cents = cover;
    await vouchers().release(conn, before.voucher_id, before.id, oldCover - cover, { userId: user && user.id, note });
  }
  const due = newTotal == null ? null : newTotal - cover;
  if (before.payment_status === 'open' && !(newTotal > 0)) v.payment_status = 'none';
  else if (before.payment_status === 'open' && cover > 0 && due <= 0) Object.assign(v, { payment_status: 'paid', paid_at: new Date(), payment_method: 'voucher' });
  else if (before.payment_status === 'none' && newTotal > 0 && order.fixed) { v.payment_status = 'open'; out.opened = order.pay_options !== 'online'; }
  await repo.update(conn, before.id, v, user && user.id);
  // Zu erstatten: bisher bar bzw. online bezahlt minus, was davon noch zu zahlen bleibt
  const refund = paid ? Math.max(0, (oldTotal || 0) - oldCover - (due || 0)) : 0;
  out[before.payment_method === 'online' ? 'refundOnline' : 'refundManual'] = refund;
  await sections.onReduce(conn, { ...order, ...v }, { oldTotal: oldTotal || 0, newTotal: newTotal || 0, refund, by, user });
  return out;
}

/**
 * Stornieren: eine Position (itemId) oder alles, was noch läuft. Laufen andere weiter, wird die Rechnung über den Rest neu ausgestellt und
 * die Differenz erstattet; sonst endet der Auftrag, dann gelten Stornogebühr und Erstattung aus dem Formular (body).
 * by: admin | booker (selbst, ohne Gebühr, alles wird erstattet)
 */
async function cancel(id, itemId, { user = null, by = 'admin', body = {}, notify = true, reply = null, occurrenceCancelled = false } = {}) {
  await withTransaction.shared(async (conn) => {
    const order = await locked(conn, id);
    const live = order.items.filter((i) => i.state !== 'ended');
    const ends = itemId ? live.filter((i) => i.id === itemId) : live;
    const lang = by === 'booker' ? order.lang : i18n.MAIN;
    if (!ends.length) throw new ValidationError({ action: i18n.t(lang, 'manage.err.ended') });
    const rest = live.filter((i) => !ends.includes(i));
    // Ein abgesagter Termin fällt auch während der Zahlung heraus; war sie schon begonnen, erstattet markPaid das Zuviel
    if (rest.length && order.waiting && !occurrenceCancelled) throw new ValidationError({ action: 'Die Online-Zahlung ist noch offen. Bis dahin lässt sich nur der ganze Auftrag stornieren.' });
    const userId = user && user.id;
    for (const it of ends) await step(it).set(conn, it.id, 'cancelled', { userId, reply });
    let money;
    if (rest.length) {
      for (const it of ends) await repo.endItem(conn, it.id);
      money = await settle(conn, order, { user, by, note: `${ends.map((i) => i.title).join(', ')} storniert` });
    } else {
      const v = order.payment_status === 'open' ? { payment_status: 'none' } : {};
      if (order.voucher_cents > 0) {
        const fee = by === 'booker' ? 0 : require('../pricing/pricing.service').parseAmount(body.cancel_fee).value || 0;
        await vouchers().release(conn, order.voucher_id, id, order.voucher_cents - amounts.voucherFeeShare(order, fee), { userId, note: 'Storno' });
      }
      await repo.update(conn, id, v, userId);
      await sections.onCancel(conn, { ...order, ...v }, by === 'booker' ? {} : body, user, { by });
      const paid = order.payment_status === 'paid' ? amounts.dueOf(order) || 0 : 0;
      money = order.payment_method === 'online' ? { refundOnline: paid } : { refundManual: paid };
    }
    // Endet mehr als eine Position oder hat sie keine eigene Seite, geht eine gemeinsame Mail hinaus (orders/mails)
    const together = ends.length > 1 || !kinds.get(ends[0].kind).pagePath;
    for (const [i, it] of ends.entries()) {
      // Der Betrag gehört zum Auftrag: nur einmal nennen
      const refund = i ? {} : { refundOnline: money.refundOnline || 0, refundManual: money.refundManual || 0 };
      await step(it).announce(it.id, 'cancelled', { from: it.status, by, notify: notify && !together, userId, occurrenceCancelled, refunded: rest.length > 0 || body.refund === '1', ...refund });
    }
    if (together) await events.emit('order.items_cancelled', { id, itemIds: ends.map((i) => i.id), notify, userId, refundOnline: rest.length > 0 || by === 'booker' || body.refund === '1' ? money.refundOnline || 0 : 0, refundManual: money.refundManual || 0 });
    await events.emit(rest.length ? 'order.changed' : 'order.cancelled', { id, itemId: itemId || null, notify, userId, cart: true });
  });
}

/** Über angefragte Positionen entscheiden, z. B. ein Produkt auf Anfrage. body: { price, tax_rate, reply, notify, force } */
async function decide(id, action, body, user) {
  const before = await service().load(id);
  const open = (o) => o.items.filter((i) => i.state === 'open');
  const reply = typeof body.reply === 'string' ? body.reply.trim().slice(0, 5000) || null : null;
  const notify = body.notify === '1';
  const { parseAmount, parseRate } = require('../pricing/pricing.service');
  const price = action === 'confirm' ? parseAmount(body.price) : {};
  const rate = action === 'confirm' && body.tax_rate ? parseRate(body.tax_rate) : {};
  if (price.error || rate.error) throw new ValidationError({ price: price.error || rate.error });
  await exclusive(await Promise.all(open(before).map((it) => step(it).needs(it.id))), async (conn) => {
    const order = await locked(conn, id);
    const items = open(order);
    if (!items.length) throw new ValidationError({ action: 'Der Stand hat sich inzwischen geändert. Bitte neu ansehen.' });
    const status = action === 'confirm' ? 'confirmed' : 'declined';
    if (action === 'confirm') {
      if (price.value == null) throw new ValidationError({ price: 'Bitte einen Preis angeben. 0 = ohne Berechnung.' });
      const missing = price.value > 0 && require('../../lib/modules').isEnabled('invoices') && !['street', 'postal_code', 'city'].every((f) => order[f]);
      if (missing) throw new ValidationError({ price: 'Für die Rechnung fehlt die Adresse der Person (Straße, PLZ, Ort).' });
      for (const it of items) {
        await step(it).price(conn, it.id, price.value, rate.value);
        await step(it).take(conn, it.id, { status, hold_until: null, force: body.force === '1' }).catch((err) => { throw err instanceof ValidationError ? new ValidationError({ stock: messagesOf(err) }) : err; });
      }
      // Über der Grenze für Online-Zahlung geht es nur auf Rechnung
      if (order.pay_options !== 'invoice' && (amounts.usablePayment(order.pay_options) === 'invoice' || amounts.overLimit(price.value))) order.pay_options = 'invoice';
    }
    for (const it of items) await step(it).set(conn, it.id, status, { userId: user.id, reply });
    await repo.update(conn, id, action === 'confirm' ? {
      pay_options: order.pay_options, payment_method: order.pay_options === 'online' ? 'online' : 'invoice', payment_status: price.value > 0 ? 'open' : 'none',
    } : { payment_status: 'none' }, user.id);
    await announceAll(items, status, { userId: user.id });
    await events.emit('order.decided', { id, status, notify, userId: user.id });
    // „Nur online“: Die Rechnung entsteht mit der Zahlung
    if (action === 'confirm' && !(order.pay_options === 'online' && price.value > 0)) await events.emit('order.confirmed', { id, itemId: null, notify, userId: user.id, cart: true, first: false });
  });
}

module.exports = { decide, isManaged, managedAmong, exclusive, payable, hold, invoiceable, toInvoice, confirmed, markPaid, setPayment, expireHolds, settle, cancel, allowsOnline };
