const crypto = require('crypto');
const config = require('../../config');
const modules = require('../../lib/modules');
const outbox = require('../../lib/outbox');
const { text } = require('../../lib/input');
const { HttpError, ValidationError } = require('../../lib/errors');
const { withTransaction } = require('../../db/pool');
const { money } = require('../../lib/money');
const i18n = require('../../lib/i18n');
const orders = require('../orders/orders.service');
const orderRepo = require('../orders/orders.repository');
const { parseAmount } = require('../pricing/pricing.service');
const repo = require('./payments.repository');

/*
 * Online-Zahlung. Jeder Anbieter ist ein eigenes Modul und meldet hier einen Adapter an:
 *
 *   key, label, hint                 Schlüssel (z. B. 'stripe'), Anzeige, kurzer Hinweis im Formular
 *   isConfigured(mode)               → true, wenn die Schlüssel für mode ('test' | 'live') in .env stehen
 *   testOnly                         true = nur Testbetrieb (eingebaute Testzahlung)
 *   createCheckout({ payment, booking, returnUrl, cancelUrl, webhookUrl, description })
 *                                    booking: der Auftrag (Nummer, Kunde, Sprache)
 *                                    → { ref, url, paymentId? }  ref: Kennung beim Anbieter, url: Bezahlseite
 *                                    Der Modus steht in payment.mode, ebenso bei allen weiteren Aufrufen.
 *   fetchStatus(payment)             → Ergebnis (siehe unten), Abfrage beim Anbieter
 *   complete(payment, query)         optional, bei der Rückkehr statt fetchStatus (z. B. PayPal: Zahlung einziehen)
 *   refund(payment, amountCents, refundId) → { ref, status: 'done' | 'pending' }  refundId taugt als Idempotenz-Schlüssel
 *   webhookRef(req)                  optional: → Kennung (ref oder paymentId) aus einer Benachrichtigung oder null
 *
 * Ergebnis: { status, providerStatus, paymentId?, error? }
 *   status: paid | processing (wird noch bestätigt) | open (nicht abgeschlossen) | failed | cancelled | expired
 *
 * Grundsatz: Einer Benachrichtigung oder Rückkehr wird nie geglaubt; der Status wird immer beim Anbieter abgefragt.
 */

const STATUSES = { created: 'angelegt', pending: 'offen', paid: 'bezahlt', failed: 'fehlgeschlagen', cancelled: 'abgebrochen', expired: 'abgelaufen' };
const REFUND_STATUSES = { pending: 'wird erstattet', done: 'erstattet', failed: 'fehlgeschlagen' };
const ROW_STATUS = { paid: 'paid', processing: 'pending', open: 'pending', failed: 'failed', cancelled: 'cancelled', expired: 'expired' };

const isEnabled = () => modules.isEnabled('payments');

/* ---------- Anbieter ---------- */

const registry = new Map();

/** Adapter anmelden; moduleName: Modul des Anbieters (ausgeschaltet = nicht anbieten) */
function registerProvider(adapter, moduleName = null) {
  if (registry.has(adapter.key)) throw new Error(`Zahlungsanbieter ${adapter.key} ist doppelt angemeldet`);
  registry.set(adapter.key, { adapter, moduleName });
}

/* Test- oder Produktivbetrieb je Anbieter: in payment_provider_settings, beim Start in den Speicher geladen.
   Vorgabe ist Test, damit niemand aus Versehen echtes Geld bewegt. */
const MODES = { test: 'Testmodus', live: 'Produktiv' };
const modes = new Map();

async function loadModes() {
  const db = require('../../db/pool');
  const [rows] = await db.query('SELECT provider, mode FROM payment_provider_settings');
  modes.clear();
  for (const r of rows) if (MODES[r.mode]) modes.set(r.provider, r.mode);
  const [[s]] = await db.query('SELECT online_max_cents, over_limit FROM payment_settings WHERE id = 1');
  if (s) limits = { max: s.online_max_cents == null ? null : Number(s.online_max_cents), over: OVER[s.over_limit] ? s.over_limit : 'invoice' };
}

/* Online-Zahlung höchstens bis zu einem Betrag (Kartenlimit, Gebühren), ebenfalls im Speicher */
const OVER = { invoice: 'Auf Rechnung buchen', request: 'Nur als Anfrage' };
let limits = { max: null, over: 'invoice' };

async function saveLimit(body, user) {
  const a = parseAmount(body.online_max);
  if (a.error) throw new ValidationError({ online_max: a.error });
  if (a.value === 0) throw new ValidationError({ online_max: 'Bitte einen Betrag über 0 angeben oder leer lassen.' });
  const over = OVER[body.over_limit] ? body.over_limit : 'invoice';
  await require('../../db/pool').query(
    `INSERT INTO payment_settings (id, online_max_cents, over_limit, updated_by_user_id) VALUES (1, ?, ?, ?)
     ON DUPLICATE KEY UPDATE online_max_cents = VALUES(online_max_cents), over_limit = VALUES(over_limit), updated_by_user_id = VALUES(updated_by_user_id)`, [a.value, over, user.id]);
  limits = { max: a.value, over };
}

const modeOf = (key) => {
  const p = registry.get(key);
  if (!p || p.adapter.testOnly) return 'test';
  return modes.get(key) || 'test';
};

/** Umschalten; produktiv nur, wenn die Live-Schlüssel in .env stehen */
async function setMode(key, mode, user) {
  const p = registry.get(key);
  if (!p || p.adapter.testOnly) throw new HttpError(404, 'Unbekannter Zahlungsanbieter');
  if (!MODES[mode]) throw new ValidationError({ mode: 'Unbekannter Modus.' });
  if (!p.adapter.isConfigured(mode)) {
    throw new ValidationError({ mode: `Für ${p.adapter.label} fehlen die Schlüssel für den ${mode === 'live' ? 'Produktivbetrieb' : 'Testbetrieb'} in .env.` });
  }
  const db = require('../../db/pool');
  await db.query(
    `INSERT INTO payment_provider_settings (provider, mode, updated_by_user_id) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE mode = VALUES(mode), updated_by_user_id = VALUES(updated_by_user_id)`, [key, mode, user.id]);
  modes.set(key, mode);
}

const usable = ({ adapter, moduleName }) => (!moduleName || modules.isEnabled(moduleName)) && adapter.isConfigured(modeOf(adapter.key));

/** Anbieter, mit denen jetzt bezahlt werden kann → [{ key, label, hint }] */
function providers() {
  if (!isEnabled()) return [];
  return [...registry.values()].filter(usable).map(({ adapter: a }) => ({
    key: a.key, label: a.label,
    // Im Testmodus sollen Buchende wissen, dass nichts abgebucht wird
    hint: !a.testOnly && modeOf(a.key) === 'test' ? 'Testmodus, es wird nichts abgebucht' : a.hint || null,
  }));
}

/** Alle angemeldeten Anbieter mit Zustand, für die Verwaltung */
function providerOverview() {
  return [...registry.values()].map(({ adapter: a, moduleName }) => ({
    key: a.key, label: a.label, module: moduleName, testOnly: !!a.testOnly,
    moduleOn: !moduleName || modules.isEnabled(moduleName),
    configured: { test: a.isConfigured('test'), live: !a.testOnly && a.isConfigured('live') },
    mode: modeOf(a.key), usable: usable({ adapter: a, moduleName }),
    webhookUrl: a.webhookRef ? `${config.publicUrl}/zahlung/webhook/${a.key}` : null,
    setup: a.setup || null,
  }));
}

function adapterFor(key) {
  const p = registry.get(key);
  if (!p) throw new HttpError(404, 'Unbekannter Zahlungsanbieter');
  return p.adapter;
}

const labelOf = (key) => (registry.has(key) ? registry.get(key).adapter.label : key);

/* ---------- Bezahlen ---------- */

const description = (o) => `${o.label} ${o.number}: ${o.title}`.slice(0, 120);

/**
 * Rückkehr-Adresse eines Frontends prüfen: nur http(s), Origin aus BOOKING_RETURN_ORIGINS oder von BOOKING_PAGE_URL bzw.
 * ROOM_REQUEST_PAGE_URL, ohne Zugangsdaten und Fragment.
 * → bereinigte Adresse oder null
 */
function validReturnUrl(raw) {
  const s = String(raw || '');
  if (!s || s.length > 1000) return null;
  let u;
  try { u = new URL(s); } catch (err) { return null; }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return null;
  const pages = [config.booking.pageUrl, config.roomRequestPageUrl, config.orderPageUrl].filter(Boolean).map((p) => new URL(p.replace('{token}', 'x')).origin);
  if (![...config.booking.returnOrigins, ...pages].includes(u.origin)) return null;
  u.hash = '';
  u.searchParams.delete('zahlung');
  return u.toString();
}

/** Wohin nach der Rückkehr vom Anbieter: Frontend-Adresse mit ?zahlung=paid|processing|failed oder null (Seite des Auftrags) */
function frontendReturn(payment, outcome) {
  const url = payment && payment.return_url ? validReturnUrl(payment.return_url) : null;
  if (!url) return null;
  const u = new URL(url);
  u.searchParams.set('zahlung', outcome === 'paid' ? 'paid' : outcome === 'processing' ? 'processing' : 'failed');
  return u.toString();
}

/**
 * Neuen Zahlungsversuch zu einem Auftrag starten: reservieren, Vorgang anlegen, Bezahlseite beim Anbieter holen.
 * → URL der Bezahlseite. Fehler als ValidationError (Schlüssel payment).
 * opts.returnUrl: geprüfte Rückkehr-Adresse eines Frontends (sonst zurück auf die Seite des Auftrags)
 */
async function start(order, providerKey, { returnUrl = null } = {}) {
  if (!isEnabled()) throw new ValidationError({ payment: 'Online-Zahlung ist derzeit nicht möglich.' });
  const offered = (await orders.payable(order)) || [];
  if (!offered.some((p) => p.key === providerKey)) {
    throw new ValidationError({ payment: offered.length ? 'Bitte eine Zahlungsart wählen.' : 'Diese Buchung lässt sich nicht online bezahlen.' });
  }
  await orders.hold(order, providerKey);
  const o = await orders.load(order.id);
  // Verfallene Reservierung: der Wertgutschein deckt jetzt alles (wieder angerechnet) → bezahlt, keine Zahlung nötig
  if (!(orders.dueOf(o) > 0)) {
    await orders.markPaid(o.id, {});
    return `${config.publicUrl}${orders.pagePath(o)}?notice=paid`;
  }
  const adapter = adapterFor(providerKey);
  const payment = {
    id: crypto.randomUUID(), order_id: o.id, provider: providerKey, mode: modeOf(providerKey),
    amount_cents: orders.dueOf(o), currency: o.currency || config.currency, return_url: returnUrl,
  };
  await withTransaction(async (conn) => {
    await repo.insert(payment, conn);
    await repo.insertItems(payment.id, orders.split(o, payment.amount_cents), conn);
  });
  const base = `${config.publicUrl}/buchung/${o.access_token}/zahlung/${payment.id}`;
  try {
    const r = await adapter.createCheckout({
      payment, booking: o, description: description(o),
      returnUrl: base, cancelUrl: `${base}?abbruch=1`,
      webhookUrl: adapter.webhookRef ? `${config.publicUrl}/zahlung/webhook/${providerKey}` : null,
    });
    await repo.update(payment.id, { status: 'pending', provider_ref: r.ref, provider_payment_id: r.paymentId || null, checkout_url: r.url });
    return r.url;
  } catch (err) {
    console.error(`Zahlung ${payment.id} (${providerKey}) ließ sich nicht starten:`, err.message);
    await repo.update(payment.id, { status: 'failed', last_error: String(err.message).slice(0, 1000) });
    throw new ValidationError({ payment: 'Die Zahlung konnte gerade nicht gestartet werden. Bitte versuchen Sie es in ein paar Minuten noch einmal.' });
  }
}

/**
 * Ergebnis des Anbieters übernehmen. Gesperrt, damit Rückkehr und Benachrichtigung nicht doppelt verbuchen.
 * Bezahlt gewinnt immer (auch nach „abgebrochen“), ein bezahlter Vorgang wird nie zurückgestuft.
 * → der Vorgang nach dem Update
 */
async function apply(paymentId, result) {
  const { payment, newlyPaid } = await withTransaction(async (conn) => {
    const p = await repo.lock(conn, paymentId);
    if (!p) throw new HttpError(404, 'Zahlung nicht gefunden');
    if (p.status === 'paid') return { payment: p, newlyPaid: false };
    const v = { provider_status: result.providerStatus ? String(result.providerStatus).slice(0, 40) : p.provider_status };
    if (result.paymentId) v.provider_payment_id = result.paymentId;
    let status = ROW_STATUS[result.status] || 'pending';
    // Bezahlt, aber ein anderer Betrag oder eine andere Währung: nicht bestätigen, in der Verwaltung prüfen
    const wrongAmount = result.amountCents != null && Number(result.amountCents) !== p.amount_cents;
    const wrongCurrency = result.currency && String(result.currency).toUpperCase() !== String(p.currency).toUpperCase();
    if (status === 'paid' && (wrongAmount || wrongCurrency)) {
      status = 'pending';
      result = { ...result, error: `Betrag beim Anbieter (${result.amountCents} ${result.currency || ''}) weicht ab, bitte prüfen.` };
    }
    // Abgebrochen/abgelaufen beim Anbieter ändert nichts an einem schon fehlgeschlagenen Vorgang
    if (!(p.status === 'failed' && ['cancelled', 'expired'].includes(status))) v.status = status;
    if (status === 'paid') v.paid_at = new Date();
    if (result.error) v.last_error = String(result.error).slice(0, 1000);
    await repo.update(p.id, v, conn);
    return { payment: { ...p, ...v }, newlyPaid: status === 'paid' };
  });
  if (payment.status === 'paid') {
    // Auch nach einem Fehler beim ersten Mal: Wartendes oder Verfallenes jetzt fest zusagen
    const o = await orders.load(payment.order_id);
    if (newlyPaid || (o && o.waiting)) await orders.markPaid(payment.order_id, { provider: payment.provider });
  }
  return payment;
}

/** Status beim Anbieter abfragen und übernehmen → Vorgang */
async function refresh(paymentId) {
  const p = await repo.findById(paymentId);
  if (!p) throw new HttpError(404, 'Zahlung nicht gefunden');
  if (!p.provider_ref) return p;
  const result = await adapterFor(p.provider).fetchStatus(p);
  return apply(p.id, result);
}

/**
 * Rückkehr vom Anbieter. → 'paid' | 'processing' | 'open'
 * cancelled: Kund:in hat abgebrochen (Rücksprung „Abbrechen“)
 */
async function handleReturn(order, paymentId, { query = {}, cancelled = false } = {}) {
  const p = await repo.findById(paymentId);
  if (!p || p.order_id !== order.id) throw new HttpError(404, 'Zahlung nicht gefunden');
  if (p.status === 'paid') return 'paid';
  const adapter = adapterFor(p.provider);
  let result;
  try {
    result = !cancelled && adapter.complete ? await adapter.complete(p, query) : await adapter.fetchStatus(p);
  } catch (err) {
    console.error(`Zahlung ${p.id}: Abfrage bei ${p.provider} fehlgeschlagen:`, err.message);
    await repo.update(p.id, { last_error: String(err.message).slice(0, 1000) });
    return 'processing';
  }
  if (cancelled && result.status === 'open') result = { ...result, status: 'cancelled' };
  const after = await apply(p.id, result);
  if (after.status === 'paid') return 'paid';
  if (result.status === 'processing') return 'processing';
  return 'open';
}

/** Benachrichtigung eines Anbieters: Kennung herausfinden, dann Status selbst abfragen */
async function handleWebhook(providerKey, req) {
  const adapter = adapterFor(providerKey);
  if (!adapter.webhookRef || !(adapter.isConfigured('test') || adapter.isConfigured('live'))) throw new HttpError(404, 'Nicht gefunden');
  const ref = await adapter.webhookRef(req);
  if (!ref) return false;
  const p = await repo.findByRef(providerKey, String(ref));
  if (!p) return false;
  await refresh(p.id);
  return true;
}

/**
 * Aufgabe: offene Vorgänge nachfragen (falls eine Benachrichtigung fehlt, z. B. lokal ohne öffentliche Adresse)
 * und alte offene Vorgänge abschließen.
 */
async function reconcile() {
  if (!isEnabled()) return;
  const db = require('../../db/pool');
  const [rows] = await db.query(
    `SELECT id, created_at FROM payments WHERE status = 'pending' AND provider_ref IS NOT NULL
      AND updated_at < ? ORDER BY updated_at LIMIT 20`, [new Date(Date.now() - 2 * 60000)]);
  for (const r of rows) {
    try {
      const p = await refresh(r.id);
      // Nach einem Tag ohne Ergebnis gilt ein offener Vorgang als abgelaufen
      if (p.status === 'pending' && new Date(r.created_at) < new Date(Date.now() - 24 * 3600000)) await repo.update(r.id, { status: 'expired' });
      else if (p.status === 'pending') await repo.update(r.id, { provider_status: p.provider_status }); // updated_at weiterschieben
    } catch (err) {
      console.error(`Zahlung ${r.id}: Abgleich fehlgeschlagen:`, err.message);
      await repo.update(r.id, { last_error: String(err.message).slice(0, 1000) });
    }
  }
  await db.query(`UPDATE payments SET status = 'expired' WHERE status = 'created' AND created_at < ?`, [new Date(Date.now() - 3600000)]);
}

/* ---------- Erstattungen ---------- */

/** Bezahlte Vorgänge eines Auftrags mit dem Betrag, der sich noch erstatten lässt */
async function refundable(orderId, conn = undefined) {
  const db = conn || require('../../db/pool');
  const [rows] = await db.query(
    `SELECT p.*, COALESCE((SELECT SUM(r.amount_cents) FROM payment_refunds r WHERE r.payment_id = p.id AND r.status = 'pending'), 0) AS pending_cents
       FROM payments p WHERE p.order_id = ? AND p.status = 'paid' ORDER BY p.paid_at DESC${conn ? ' FOR UPDATE' : ''}`, [orderId]);
  const list = rows.map((p) => ({ ...p, left: p.amount_cents - p.refunded_cents - Number(p.pending_cents) })).filter((p) => p.left > 0);
  return { payments: list, total: list.reduce((s, p) => s + p.left, 0) };
}

/** In einer Transaktion: Erstattung über amount auf die bezahlten Vorgänge verteilen und einreihen */
async function queueRefund(conn, orderId, amount, userId) {
  const r = await refundable(orderId, conn);
  if (!(amount > 0)) throw new ValidationError({ refund: 'Bitte einen Betrag über 0 angeben.' });
  if (amount > r.total) throw new ValidationError({ refund: `Höchstens ${money(r.total)} lassen sich erstatten.` });
  let rest = amount;
  for (const p of r.payments) {
    if (!rest) break;
    const part = Math.min(rest, p.left);
    const id = crypto.randomUUID();
    await repo.insertRefund({ id, payment_id: p.id, amount_cents: part, created_by_user_id: userId }, conn);
    await outbox.enqueue({
      channel: 'payment_refund', label: `Erstattung ${money(part)} über ${labelOf(p.provider)}`,
      payload: { refundId: id }, refType: 'order', refId: orderId, userId,
    }, conn);
    rest -= part;
  }
}

/** Erstattung aus der Verwaltung (ohne Stornierung) */
async function refundManually(orderId, body, user) {
  if (!isEnabled()) throw new ValidationError({ refund: 'Das Modul Online-Zahlung ist ausgeschaltet.' });
  const a = parseAmount(body.refund_amount);
  if (a.error) throw new ValidationError({ refund: `Erstattung: ${a.error}` });
  await withTransaction((conn) => queueRefund(conn, orderId, a.value, user.id));
}

/** Zusteller der Warteschlange: Erstattung beim Anbieter ausführen */
async function deliverRefund({ refundId }, row) {
  const db = require('../../db/pool');
  const [[r]] = await db.query('SELECT * FROM payment_refunds WHERE id = ?', [refundId]);
  if (!r || r.status !== 'pending') return;
  const p = await repo.findById(r.payment_id);
  let res;
  try {
    res = await adapterFor(p.provider).refund(p, r.amount_cents, r.id);
  } catch (err) {
    // Abweisung durch den Anbieter (4xx) wird nicht wiederholt
    const permanent = err.permanent || (err.status >= 400 && err.status < 500 && err.status !== 429);
    if (permanent || row.attempts >= outbox.MAX_ATTEMPTS) await repo.updateRefund(r.id, { status: 'failed', last_error: String(err.message).slice(0, 1000) });
    else await repo.updateRefund(r.id, { last_error: String(err.message).slice(0, 1000) });
    throw Object.assign(err, { permanent });
  }
  await withTransaction(async (conn) => {
    const fresh = await repo.lockRefund(conn, r.id);
    if (fresh.status !== 'pending') return;
    await repo.updateRefund(r.id, { status: 'done', provider_ref: res && res.ref ? String(res.ref).slice(0, 100) : null, last_error: null }, conn);
    const locked = await repo.lock(conn, p.id);
    await repo.update(p.id, { refunded_cents: locked.refunded_cents + r.amount_cents }, conn);
    // Alles erstattet: Auftrag „erstattet“
    const [[sum]] = await conn.query(
      "SELECT COALESCE(SUM(amount_cents - refunded_cents), 0) AS left_cents FROM payments WHERE order_id = ? AND status = 'paid'", [p.order_id]);
    if (Number(sum.left_cents) <= 0) await orderRepo.update(conn, p.order_id, { payment_status: 'refunded' }, null);
  });
}

/* ---------- Stornieren ---------- */

/** Felder „Erstatten“ im Formular Stornieren, oder null ohne Online-Zahlung */
async function cancelData(orderId) {
  if (!isEnabled()) return null;
  const r = await refundable(orderId);
  if (!r.total) return null;
  return { total: r.total, providers: [...new Set(r.payments.map((p) => labelOf(p.provider)))] };
}

/**
 * In der Transaktion der Stornierung: gewählte Erstattung einreihen (Vorgabe: bezahlt minus Stornogebühr).
 * by booker (selbst storniert bis zur Frist): alles Bezahlte wird erstattet
 */
async function onCancel(conn, orderId, body, user, { by = 'admin' } = {}) {
  if (!isEnabled()) return;
  if (by === 'booker') {
    const r = await refundable(orderId, conn);
    if (r.total > 0) await queueRefund(conn, orderId, r.total, null);
    return;
  }
  if (body.refund !== '1') return;
  if (!require('../../lib/access').can(user, 'payments', 'write')) throw new ValidationError({ refund: 'Für Erstattungen fehlt Ihnen das Recht „Online-Zahlungen bearbeiten“.' });
  let amount;
  if (text(body.refund_amount)) {
    const a = parseAmount(body.refund_amount);
    if (a.error) throw new ValidationError({ refund: `Erstattung: ${a.error}` });
    amount = a.value;
  } else {
    const fee = parseAmount(body.cancel_fee);
    const r = await refundable(orderId, conn);
    amount = r.total - (fee.value || 0);
    if (amount <= 0) throw new ValidationError({ refund: 'Nach Abzug der Stornogebühr bleibt nichts zu erstatten.' });
  }
  await queueRefund(conn, orderId, amount, user.id);
}

/** In der Transaktion: Person storniert, Summe kleiner → Differenz der Online-Zahlung erstatten (refund: ohne Gutschein-Anteil) */
async function onReduce(conn, orderId, { oldTotal, newTotal, refund, user }) {
  if (!isEnabled()) return;
  const r = await refundable(orderId, conn);
  const amount = Math.min(refund != null ? refund : (oldTotal || 0) - (newTotal || 0), r.total);
  if (amount > 0) await queueRefund(conn, orderId, amount, user ? user.id : null);
}

/* ---------- Anzeige ---------- */

async function adminData(order) {
  if (!isEnabled()) return null;
  const payments = await repo.forOrder(order.id);
  if (!payments.length && order.payment_method !== 'online') return null;
  const refunds = await repo.refundsForOrder(order.id);
  const r = await refundable(order.id);
  const paid = payments.filter((p) => p.status === 'paid');
  const paidSum = paid.reduce((s, p) => s + p.amount_cents, 0);
  return {
    orderId: order.id,
    payments: payments.map((p) => ({ ...p, provider_label: labelOf(p.provider), status_text: STATUSES[p.status] || p.status })),
    refunds: refunds.map((x) => ({ ...x, provider_label: labelOf(x.provider), status_text: REFUND_STATUSES[x.status] || x.status })),
    refundable: r.total,
    doublePaid: paid.length > 1 && paidSum > (order.total_cents || 0),
    paidSum,
  };
}

/** Bezahl-Box auf der Seite der Buchenden, oder null */
async function publicData(orderId) {
  if (!isEnabled()) return null;
  const order = await orders.load(orderId);
  const offered = await orders.payable(order);
  if (!offered || !offered.length) return null;
  return {
    providers: offered, amount: await orders.payableAmount(order), preselect: order.payment_provider, holdUntil: order.hold_until,
    // auf Rechnung wechseln, z. B. nach einer abgelehnten Karte
    invoice: await orders.invoiceable(order),
    texts: orders.payTexts(order), expired: !order.hold_until && order.waiting,
  };
}

/** GET /api/bookings/:token: ob und womit sich der Auftrag jetzt online bezahlen lässt */
async function apiData(orderId, lang) {
  const d = await publicData(orderId);
  if (!d) return null;
  return {
    providers: d.providers.map((p) => ({ key: p.key, label: p.label, hint: p.hint || null })),
    amount: d.amount, preselect: d.preselect || null, hold_until: d.holdUntil,
    invoice: d.invoice ? { label: i18n.t(lang, 'pay.to_invoice'), hint: i18n.t(lang, 'pay.to_invoice_hint') } : null, // POST …/:token/invoice
  };
}

async function list(q) {
  const rows = await repo.list(q);
  const info = await orders.describe(rows.map((p) => p.order_id));
  return rows.map((p) => ({ ...p, title: (info[p.order_id] || {}).title || '', order_url: (info[p.order_id] || {}).url || null, provider_label: labelOf(p.provider), status_text: STATUSES[p.status] || p.status }));
}

module.exports = {
  onReduce,
  STATUSES, REFUND_STATUSES, MODES, OVER, limit: () => limits, saveLimit, isEnabled, registerProvider, providers, providerOverview, labelOf, loadModes, modeOf, setMode,
  start, apply, refresh, handleReturn, handleWebhook, reconcile,
  refundable, refundManually, deliverRefund, cancelData, onCancel, adminData, publicData, apiData, list,
  validReturnUrl, frontendReturn,
  countByStatus: repo.countByStatus, findById: repo.findById,
};
