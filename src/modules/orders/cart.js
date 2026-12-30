// Kasse: Termine, Räume und Produkte prüfen und abschicken, eines allein oder mit dem Modul „Warenkorb“ (modules/cart) mehrere gemeinsam.
// Der Warenkorb liegt im Browser, hier wird nichts zwischengespeichert.
//
// Alles, was sich direkt buchen lässt, wird ein Auftrag (flow.js) mit einer Zahlung. Was das Team erst prüft, bekommt je einen eigenen
// Auftrag mit eigener Nummer; alle zusammen tragen dieselbe cart_id. Bezahlt wird nur, was fest ist. Alles oder nichts: Geht eine Position
// nicht mehr wie gezeigt, wird gar nichts angelegt. Eine einzelne Buchung oder ein einzelner Raum läuft wie ohne Warenkorb.
//
// Eine Positionsart macht mit, wenn sie cart anbietet (kinds.js):
//   async prepare(pos, { lang, common, files, ip })   legt nichts an → { state, title, when, reasons, errors, lines: [{ label, total_cents, tax_rate }], cents, …
//       state   direct | request | waitlist | unavailable | null (Angaben fehlen, siehe errors)
//       apart   true: direkt gebucht, aber außerhalb abgerechnet bzw. ohne Preis → eigener Auftrag
//       pay     invoice | online | both, null = nichts zu zahlen; address: Rechnungsadresse nötig; options: eingestellte Zahlungsarten (managed)
//       needs   Zeilen, die zu sperren sind (flow.js); data: für die eigenen Schritte danach }
//   async place(conn, x, { orderId, options, status, hold_until, lang, source })   Position im gemeinsamen Auftrag anlegen → id
//   async own(x, { lang, source, common, ip, review, provider, solo })             mit eigenem Auftrag → { orderId, token }
//       binding true: wird erst geprüft, die Person bucht aber schon verbindlich (Freigabe), anders als bei einer Anfrage
//   reviewBinds true: gilt so auch, wenn erst der Betrag zur Prüfung führt (Grenze für Online-Zahlung)
//   directText: eigener Text statt „sofort gebucht“ (Schlüssel)
//   managed true: auch eine Anfrage ist ein Auftrag aus flow.js, own entfällt (place mit status requested)
//   discount(x, voucher, lang)   Rabattcode anwenden, eventId an x: wofür er gelten muss
const crypto = require('crypto');
const config = require('../../config');
const events = require('../../lib/events');
const i18n = require('../../lib/i18n');
const { toPlainText } = require('../../lib/richtext');
const modules = require('../../lib/modules');
const countries = require('../../lib/countries');
const { isAddress } = require('../../lib/mailer');
const { text, lengthErrors } = require('../../lib/input');
const { ValidationError } = require('../../lib/errors');
const repo = require('./orders.repository');
const kinds = require('./kinds');
const amounts = require('./amounts');
const flow = require('./flow');
const pages = require('./order.pages');

const MAX = 20;
const FIELDS = { first_name: 100, last_name: 100, company: 200, email: 255, phone: 50, street: 200, postal_code: 20, city: 100, country: 2, vat_id: 30 };
const ADDRESS = ['street', 'postal_code', 'city'];
/** Fehler unter diesen Namen gehören zu den gemeinsamen Angaben, nicht zur Position */
const COMMON = new Set([...Object.keys(FIELDS), 'salutation', 'message', 'privacy', 'terms', 'payment', 'voucher_code', 'website']);

const str = (v) => (v == null || typeof v === 'object' ? '' : String(v));
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const fail = (errors, positions = []) => { throw Object.assign(new ValidationError(errors), { positions }); };
const sum = (list, f) => list.reduce((s, x) => s + (f(x) || 0), 0);

/* ---------- Gemeinsame Angaben ---------- */

async function readCommon(json, lang) {
  const T = (key, vars) => i18n.t(lang, key, vars);
  const raw = obj(json.booker);
  const errors = {};
  const who = Object.fromEntries(Object.keys(FIELDS).map((f) => [f, text(str(raw[f]))]));
  if (who.country) who.country = who.country.toUpperCase();
  who.message = text(str(json.message));
  for (const f of ['first_name', 'last_name', 'email']) if (!who[f]) errors[f] = T(`booking.err.${f}`);
  if (who.email && !isAddress(who.email)) errors.email = T('booking.err.email_invalid');
  if (who.country && !countries.isCountry(who.country)) errors.country = T('booking.err.country');
  const limits = { ...FIELDS, message: 5000 };
  for (const f of Object.keys(lengthErrors(who, limits))) if (!errors[f]) errors[f] = T('booking.err.max_chars', { max: limits[f] });
  const options = modules.isEnabled('salutations') ? await require('../salutations/salutations.service').options(lang) : null;
  who.salutation = options ? text(str(raw.salutation)) : null;
  if (who.salutation && !options.some((o) => o.key === who.salutation)) errors.salutation = T('booking.err.salutation_invalid');
  return { who, errors, given: Object.keys(raw).length > 0 };
}

/** Adressen von Bedingungen und Datenschutz (Links in „Texte und Links“, sonst .env) */
async function legalUrls(lang) {
  const site = require('../site-content/site-content.service');
  const [terms, privacy] = await Promise.all([site.linkUrl('terms', lang), site.linkUrl('privacy', lang)]);
  return { terms: terms || config.booking.termsUrl, privacy: privacy || config.booking.privacyUrl };
}

/* ---------- Prüfen ---------- */

const filesOf = (files, i) => { const p = `item${i}_`; return files.filter((f) => String(f.fieldname).startsWith(p)).map((f) => ({ ...f, fieldname: f.fieldname.slice(p.length) })); };

async function preparePositions(json, ctx, common) {
  const list = [];
  for (const [index, p] of json.positions.entries()) {
    const pos = { ...obj(p) };
    const kind = str(pos.kind);
    const def = kinds.isOn(kind) ? kinds.get(kind) : null;
    pos.ref = str(pos.ref);
    const x = def && def.cart && pos.ref ? await def.cart.prepare(pos, { lang: ctx.lang, ip: ctx.ip, common, files: filesOf(ctx.files, index) })
      : { state: 'unavailable', title: null, reasons: [i18n.t(ctx.lang, 'cart.gone')] };
    list.push({ when: null, reasons: [], errors: {}, lines: [], cents: null, pay: null, ...x, index, kind, def });
  }
  return list;
}

/** Welche Zahlung alle Positionen erlauben → { invoice, online: [Anbieter], limit } oder null (nichts zu zahlen) */
function choicesFor(direct, due) {
  const paid = direct.filter((x) => x.pay);
  if (!paid.length || !(due > 0)) return null;
  const providers = amounts.paymentProviders();
  let invoice = paid.every((x) => x.pay !== 'online');
  let online = providers.length > 0 && paid.every((x) => x.pay !== 'invoice');
  // Das eine nur online, das andere nur auf Rechnung: online geht für beide
  if (!invoice && !online) { online = providers.length > 0; invoice = !online; }
  const limit = online ? amounts.overLimit(due) : null;
  if (limit) { invoice = true; online = false; }
  return { invoice, online: online ? providers : [], limit };
}

/** Gutschein- bzw. Rabattcode auf das direkt Gebuchte → { voucher, cover, discount } */
async function applyVoucher(code, direct, { lang, ip, email, conn }) {
  const none = { voucher: null, cover: 0, discount: 0 };
  if (!code) return none;
  const T = (key, vars) => i18n.t(lang, key, vars);
  const no = (key, vars) => { throw new ValidationError({ voucher_code: T(key, vars) }); };
  if (!modules.isEnabled('vouchers')) no('voucher.err.disabled');
  const vs = require('../vouchers/vouchers.service');
  const v = await vs.check(code, { email, lang, ip, conn });
  const total = sum(direct, (x) => x.cents);
  if (v.kind === 'value') return total > 0 ? { voucher: v, cover: Math.min(v.balance_cents, total), discount: 0 } : no('cart.err.voucher_none');
  // Rabattcode: gilt für Termine, auf die er passt. Prozent auf jeden, ein fester Betrag einmal auf den teuersten
  const fit = [];
  let why = null;
  for (const x of direct.filter((y) => y.def.cart.discount && y.cents > 0)) {
    try { await vs.check(code, { email, lang, eventId: x.eventId, total: x.cents, conn }); fit.push(x); } catch (err) { if (!(err instanceof ValidationError)) throw err; why = err; }
  }
  if (!fit.length) { if (why) throw why; no('cart.err.voucher_none'); }
  const on = v.discount_percent != null ? fit : [fit.sort((a, b) => b.cents - a.cents)[0]];
  let discount = 0;
  for (const x of on) discount += x.def.cart.discount(x, v, lang);
  return { voucher: v, cover: 0, discount };
}

/** Alles prüfen und einteilen. final: beim Abschicken (gemeinsame Angaben sind Pflicht) */
async function examine(json, ctx, { final = false } = {}) {
  const { lang } = ctx;
  const T = (key, vars) => i18n.t(lang, key, vars);
  if (!Array.isArray(json.positions) || !json.positions.length) fail({ positions: T('cart.err.empty') });
  if (json.positions.length > 1 && !modules.isEnabled('cart')) fail({ positions: T('cart.err.single') });
  if (json.positions.length > MAX) fail({ positions: T('cart.err.max', { max: MAX }) });
  if (text(str(json.website))) fail({ positions: T('booking.err.rejected') }); // Falle für Bots
  const { who, errors, given } = await readCommon(json, lang);
  const ask = final || given;
  const common = { booker: who, message: who.message };
  const list = await preparePositions(json, ctx, common);
  const legal = await legalUrls(lang);

  // Gemeinsame Angaben nur einmal melden, auch wenn mehrere Positionen sie verlangen
  for (const x of list) {
    for (const [k, msg] of Object.entries(x.errors)) if (COMMON.has(k)) { if (!errors[k]) errors[k] = msg; delete x.errors[k]; }
  }
  const usable = list.filter((x) => ['direct', 'request', 'waitlist'].includes(x.state));
  let direct = usable.filter((x) => x.state === 'direct' && !x.apart);
  let v = { voucher: null, cover: 0, discount: 0 };
  let voucherError = null;
  const code = text(str(json.voucher_code));
  // Eine einzelne Buchung, die erst geprüft wird: Der Code gilt trotzdem. Ein Rabatt steht gleich im Preis, ein Wertgutschein wird mit der Bestätigung angerechnet
  const alone = list.length === 1 && usable[0] && usable[0].def.cart.discount && !usable[0].external && usable[0].cents > 0 ? usable[0] : null;
  let voucherLater = false;
  try {
    v = await applyVoucher(code, direct.length || !alone ? direct : [alone], { lang, ip: ctx.ip, email: who.email });
    if (!direct.length) { voucherLater = v.cover > 0; v = { ...v, cover: 0 }; }
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    voucherError = err.errors.voucher_code;
  }
  const choices = choicesFor(direct, sum(direct, (x) => x.cents) - v.cover);
  const limit = choices && choices.limit;
  if (limit && limit.over === 'request') {
    // Zu hoch für die Online-Zahlung und so eingestellt: alles zuerst prüfen
    for (const x of direct) Object.assign(x, { review: true, binding: !!x.def.cart.reviewBinds, state: 'request', reasons: [...x.reasons, amounts.limitNote(limit, lang)] });
    direct = [];
    if (alone) { voucherLater = v.cover > 0; v = { ...v, cover: 0 }; } else {
      if (code && !voucherError) voucherError = T('cart.err.voucher_none');
      v = { voucher: null, cover: 0, discount: 0 };
    }
  }
  const own = usable.filter((x) => !direct.includes(x));
  const total = sum(direct, (x) => x.cents);
  const due = total - v.cover;
  const pay = direct.length && due > 0 ? choices : null;
  const chosen = str(json.payment);
  let provider = null;
  if (pay && pay.online.length) {
    if (pay.online.some((p) => p.key === chosen)) provider = chosen;
    else if (!(chosen === 'invoice' && pay.invoice)) {
      if (!chosen && !pay.invoice && pay.online.length === 1) provider = pay.online[0].key;
      else if (final || chosen) errors.payment = T('booking.err.payment');
    }
  } else if (pay && chosen && chosen !== 'invoice') errors.payment = limit ? amounts.limitNote(limit, lang, { exceeded: true }) : T('booking.err.payment');
  const address = usable.some((x) => x.address);
  if (address) for (const f of ADDRESS) if (!who[f]) errors[f] = T(`booking.err.${f}`);
  if (legal.privacy && json.privacy_accepted !== true) errors.privacy = T('booking.err.privacy');
  if (legal.terms && json.terms_accepted !== true) errors.terms = T('booking.err.terms');
  if (voucherError) errors.voucher_code = voucherError;
  // Vor der Kasse nur melden, was schon angegeben ist
  const shown = ask ? errors : Object.fromEntries(Object.entries(errors).filter(([k]) => k === 'voucher_code' || k === 'payment'));
  const later = own.filter((x) => !x.external);
  const r = {
    lang, list, direct, own, later, who, common, legal, address, errors: shown, choices: pay, invoiced: chosen === 'invoice', limit: limit && limit.over === 'invoice' ? limit : null, provider,
    total, due, ...v, voucherLater, code,
    // Einzeln führt das Modul seinen Auftrag selbst. Löst es keine Gutscheine ein (Räume), übernimmt das der gemeinsame Auftrag
    solo: list.length === 1 && !list[0].def?.cart?.managed && !(v.cover && !list[0].def.cart.discount),
    laterCents: sum(later, (x) => x.cents), laterOpen: later.some((x) => x.cents == null),
  };
  r.signature = crypto.createHash('sha256').update(JSON.stringify([list.map((x) => [x.kind, x.state, x.review || false, x.title, x.when, x.cents]), r.total, r.cover, r.discount, pay ? [pay.invoice, pay.online.map((p) => p.key)] : null])).digest('hex').slice(0, 32);
  return r;
}

/* ---------- Ausgabe ---------- */

/** Hier ist verbindlich etwas zu zahlen, oder es gibt keinen anderen Weg (Produkte): gehört in die Kasse. Sonst reicht das Formular des Moduls */
const needsCheckout = (x) => !!x.state && x.state !== 'unavailable' && (!!x.def.cart.managed || ((x.state === 'direct' || !!x.binding) && !x.external && x.cents !== 0));

/** Beschriftung des verbindlichen Knopfs, nach dem Stärksten im Warenkorb */
function buttonOf(r) {
  if (r.direct.length && r.due > 0) return 'cart.button.pay';
  if (r.direct.length || r.own.some((x) => x.state === 'direct' || x.binding)) return 'cart.button.book';
  return r.own.length && r.own.every((x) => x.state === 'waitlist') ? 'form.submit.waitlist' : 'cart.button.request';
}

function toApi(r) {
  const { lang } = r;
  const T = (key, vars) => i18n.t(lang, key, vars);
  const m = (cents) => i18n.money(cents, config.currency, lang);
  const amount = (cents) => ({ cents, text: cents == null ? T('room.on_request') : m(cents) });
  const bad = r.list.some((x) => !['direct', 'request', 'waitlist'].includes(x.state) || Object.keys(x.errors).length);
  const split = r.list.length > 1 && r.own.length > 0;
  const lines = r.direct.flatMap((x) => x.lines).filter((l) => l.total_cents);
  const payText = !r.choices ? null : r.provider ? T('cart.pay_online', { minutes: amounts.holdMinutes() }) : !r.choices.online.length || r.invoiced ? T('cart.pay_invoice') : null;
  return {
    ready: !bad && !Object.keys(r.errors).length, signature: r.signature, currency: config.currency, errors: r.errors,
    positions: r.list.map((x) => ({
      index: x.index, kind: x.kind, title: x.title, when_text: x.when, state: x.state, state_text: T(x.state === 'direct' && x.directText ? x.directText : `cart.state.${x.binding ? 'approval' : x.state || 'incomplete'}`), checkout: needsCheckout(x), reasons: x.reasons, errors: x.errors,
      // Eigener Auftrag mit eigener Nummer; bezahlt wird erst nach der Zusage bzw. außerhalb
      separate: split && r.own.includes(x), external_note: x.external ? T('cart.external') : null, price_groups: x.price_groups || [],
      lines: x.lines.map((l) => ({ label: l.label, total: l.total_cents, total_text: l.total_cents == null ? T('room.on_request') : m(l.total_cents), tax_rate: l.tax_rate })), total: x.state ? { ...amount(x.cents), binding: r.direct.includes(x) } : null,
    })),
    summary: {
      total: r.direct.length ? { label: T('cart.total'), ...amount(r.total) } : null,
      discount: r.discount ? { label: T('voucher.item.discount', { code: r.voucher.code }), ...amount(r.discount) } : null,
      voucher: r.cover ? { label: T('summary.voucher', { code: r.voucher.code }), ...amount(r.cover) } : null,
      voucher_note: r.voucherNote || null, // Wertgutschein, der erst mit der Bestätigung angerechnet wird
      // Zwei Summen: was jetzt fest gebucht und zu zahlen ist, und was erst nach der Zusage dazukommt
      now: r.direct.length ? { label: T(r.provider || (r.choices && r.choices.online.length && !r.invoiced) ? 'cart.now' : 'cart.now_invoice'), ...amount(r.due), taxes: amounts.taxBreakdown(lines) } : null,
      later: r.later.length ? { label: T('cart.later'), cents: r.laterCents, text: r.laterOpen && !r.laterCents ? T('room.on_request') : m(r.laterCents), note: r.laterOpen ? T('cart.later_open') : null } : null,
      payment: r.choices ? { invoice: r.choices.invoice, online: r.choices.online.map((p) => ({ key: p.key, label: p.label, hint: p.hint || null })), note: r.limit ? amounts.limitNote(r.limit, lang) : null, text: payText } : null,
      split_note: split ? T(r.direct.length ? 'cart.split' : 'cart.split_requests') : null,
      address_required: r.address, billing_label: T('form.billing_address'), terms_url: r.legal.terms, privacy_url: r.legal.privacy,
      handover_text: r.handover || null,
      button: T(buttonOf(r)),
    },
  };
}

/** Übergabe-Text und Hinweis zum Gutschein (aus „Texte und Links“, sonst der mitgelieferte) */
async function withTexts(r) {
  r.handover = await pages.handover(r.list.map((x) => ({ kind: x.kind, state: 'open' })), r.lang);
  if (r.voucherLater) {
    const site = require('../site-content/site-content.service');
    const html = site.isEnabled() ? (await site.texts(r.lang)).voucher_on_confirm : null;
    r.voucherNote = (html && toPlainText(html)) || i18n.t(r.lang, 'cart.voucher_later');
  }
  return r;
}

/** Prüfen, ohne etwas anzulegen */
async function check(json, ctx) {
  try {
    return toApi(await withTexts(await examine(json, ctx)));
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return { ready: false, signature: null, currency: config.currency, errors: err.errors, positions: [], summary: null };
  }
}

/* ---------- Abschicken ---------- */

/** Fehler eines Moduls auf gemeinsame Angaben und die Position aufteilen */
function rethrow(err, x) {
  if (!(err instanceof ValidationError)) throw err;
  const errors = {};
  const own = {};
  for (const [k, msg] of Object.entries(err.errors)) (COMMON.has(k) ? errors : own)[k] = msg;
  fail(Object.keys(own).length ? { ...errors, positions: `${x.title}: ${Object.values(own).join(' ')}` } : errors, Object.keys(own).length ? [{ index: x.index, errors: own }] : []);
}

const orderRow = async (conn, r, more) => ({
  ...r.who, number: await repo.newNumber(conn), access_token: crypto.randomBytes(32).toString('base64url'), currency: config.currency, source: 'api', lang: r.lang,
  terms_accepted_at: r.legal.terms ? new Date() : null, privacy_accepted_at: r.legal.privacy ? new Date() : null, voucher_cents: 0, payment_status: 'none', ...more,
});

/** → { token, pending: Online-Zahlung nötig, thanks } */
async function submit(json, ctx) {
  const T = (key) => i18n.t(ctx.lang, key);
  const r = await examine(json, ctx, { final: true });
  const broken = r.list.filter((x) => !['direct', 'request', 'waitlist'].includes(x.state) || Object.keys(x.errors).length);
  if (broken.length || Object.keys(r.errors).length) {
    fail({ ...r.errors, ...(broken.length ? { positions: T('cart.err.positions') } : {}) },
      broken.map((x) => ({ index: x.index, state: x.state, errors: Object.keys(x.errors).length ? x.errors : { position: x.reasons.join(' ') || T('cart.gone') } })));
  }
  if (json.signature != null && str(json.signature) !== r.signature) fail({ changed: T('cart.err.changed') });
  if (r.solo) return submitSolo(r, json, ctx);

  const cartId = crypto.randomUUID();
  let main = null;
  const orders = [];
  await flow.exclusive([...r.direct, ...r.own].map((x) => x.needs), async (conn) => {
    if (r.direct.length) main = await placeDirect(conn, r, cartId, ctx);
    if (main) orders.push(main);
    for (const x of r.own) {
      try {
        orders.push(x.def.cart.managed ? await placeRequest(conn, r, x, cartId) : await placeOwn(conn, r, x, cartId, ctx));
      } catch (err) { rethrow(err, x); }
    }
    await events.emit('cart.placed', { cartId, orderId: (main || orders[0]).id, direct: !!main, pending: !!main && !!r.provider });
  });
  const first = main || orders[0];
  return { token: first.token, pending: !!main && !!r.provider, thanks: T(`cart.thanks.${!main ? 'request' : r.provider ? 'pending' : r.own.length ? 'mixed' : 'booked'}`) };
}

/** Alles direkt Buchbare in einen Auftrag: gehalten bis zur Online-Zahlung oder gleich fest */
async function placeDirect(conn, r, cartId, ctx) {
  const T = (key) => i18n.t(r.lang, key);
  // Code gesperrt erneut prüfen (gleichzeitige Bestellungen), vor dem ersten Lesen ohne Sperre
  if (r.voucher) {
    const v = await require('../vouchers/vouchers.service').check(r.code, { email: r.who.email, lang: r.lang, conn });
    if (v.id !== r.voucher.id || (v.kind === 'value' && Math.min(v.balance_cents, r.total) !== r.cover)) fail({ changed: T('cart.err.changed') });
  }
  const options = !r.choices || !r.choices.online.length ? 'invoice' : r.choices.invoice ? 'both' : 'online';
  const status = r.provider ? 'pending' : 'confirmed';
  const covered = r.cover > 0 && r.due <= 0;
  const id = crypto.randomUUID();
  const row = await orderRow(conn, r, {
    cart_id: cartId, pay_options: options, voucher_id: r.voucher && r.voucher.id, voucher_code: r.voucher && r.voucher.code,
    payment_method: r.provider ? 'online' : covered ? 'voucher' : 'invoice', payment_provider: r.provider,
    payment_status: covered ? 'paid' : r.total > 0 ? 'open' : 'none', paid_at: covered ? new Date() : null,
  });
  await repo.create(conn, id, row);
  const hold = r.provider ? amounts.holdUntil() : null;
  const placed = [];
  for (const x of r.direct) {
    try {
      placed.push([x, await x.def.cart.place(conn, x, { orderId: id, options, status, hold_until: hold, lang: r.lang, source: 'api', ip: ctx.ip })]);
    } catch (err) { rethrow(err, x); }
  }
  const order = await repo.findById(id, conn);
  if (order.total_cents !== r.total) fail({ changed: T('cart.err.changed') });
  if (r.cover) {
    if (await require('../vouchers/vouchers.service').redeem(conn, r.voucher.id, id, r.cover, null) !== r.cover) fail({ changed: T('cart.err.changed') });
    await repo.update(conn, id, { voucher_cents: r.cover }, null);
  }
  for (const [x, itemId] of placed) await x.def.flow.announce(itemId, status, { from: null, source: 'api' });
  if (status === 'confirmed') await events.emit('order.confirmed', { id, itemId: null, notify: true, userId: null, cart: true });
  return { id, token: row.access_token };
}

/** Anfrage einer Art, deren Auftrag flow.js führt (Produkte) */
async function placeRequest(conn, r, x, cartId) {
  const id = crypto.randomUUID();
  const options = amounts.usablePayment(x.options || 'invoice');
  const row = await orderRow(conn, r, { cart_id: cartId, pay_options: options, payment_method: 'invoice' });
  await repo.create(conn, id, row);
  const itemId = await x.def.cart.place(conn, x, { orderId: id, options, status: 'requested', hold_until: null, lang: r.lang, source: 'api' });
  await x.def.flow.announce(itemId, 'requested', { from: null, source: 'api' });
  return { id, token: row.access_token };
}

/** Eigener Auftrag, den das Modul der Position führt */
async function placeOwn(conn, r, x, cartId, ctx) {
  const o = await x.def.cart.own(x, { lang: r.lang, source: 'api', ip: ctx.ip, review: !!x.review, provider: r.provider, common: { ...r.common, privacy_accepted: true, terms_accepted: true } });
  await repo.update(conn, o.orderId, { cart_id: cartId }, null);
  return { id: o.orderId, token: o.token };
}

/** Eine einzelne Buchung bzw. ein einzelner Raum: wie über die API des Moduls, mit dessen Mails und Seite */
async function submitSolo(r, json, ctx) {
  const x = r.list[0];
  let o;
  try {
    o = await x.def.cart.own(x, { lang: r.lang, source: 'api', ip: ctx.ip, review: !!x.review, provider: r.provider, solo: true,
      common: { ...r.common, privacy_accepted: true, terms_accepted: true, payment: r.provider || 'invoice', ...(r.code ? { voucher_code: r.code } : {}) } });
  } catch (err) { rethrow(err, x); }
  const order = await require('./orders.service').load(o.orderId);
  const pending = order.waiting;
  return { token: o.token, pending, thanks: i18n.t(ctx.lang, `cart.thanks.${pending ? 'pending' : order.fixed ? 'booked' : 'request'}`) };
}

module.exports = { check, submit };
