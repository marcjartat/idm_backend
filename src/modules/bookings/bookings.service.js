const crypto = require('crypto');
const config = require('../../config');
const { withTransaction } = require('../../db/pool');
const modules = require('../../lib/modules');
const repo = require('./bookings.repository');
const orders = require('../orders/orders.repository');
const { PAYMENT_STATUSES, PAYMENT_METHODS, dueOf, voucherFeeShare, taxBreakdown, amountsVisible, paymentProviders, paymentLabel, holdMinutes, holdUntil, onlineLimit, overLimit, limitNote } = require('../orders/amounts');
const flow = require('../orders/flow');
const settings = require('./bookings.settings');
const extensions = require('./booking-extensions');
const occRepo = require('../events/occurrences.repository');
const addons = require('../orders/addons');
const addonCtx = require('./booking-addons');
const occService = require('../events/occurrences.service');
const { text, lengthErrors } = require('../../lib/input');
const countries = require('../../lib/countries');
const { HttpError, ValidationError } = require('../../lib/errors');
const events = require('../../lib/events');
const i18n = require('../../lib/i18n');
const { money } = require('../../lib/money');

const STATUSES = {
  received: 'Eingegangen',
  requested: 'Angefragt',
  waitlisted: 'Warteliste',
  pending: 'Wartet auf Zahlung',
  confirmed: 'Bestätigt',
  declined: 'Abgelehnt',
  cancelled: 'Storniert',
  expired: 'Verfallen (nicht bezahlt)',
};

/** Modul vouchers (Gutscheine), wenn eingeschaltet, sonst null */
const vouchers = () => (modules.isEnabled('vouchers') ? require('../vouchers/vouchers.service') : null);
/** Für schon eingelöste Codes (Anrechnen, Zurückbuchen), auch wenn das Modul inzwischen aus ist */
const voucherSvc = () => require('../vouchers/vouchers.service');

/**
 * Zahlungsarten im Formular eines Termins: { online: [Anbieter], invoice: bool } oder null (keine Wahl, Rechnung).
 * Online nur bei direkter Buchung mit Preisen.
 */
function paymentChoices(setting, pricing, { forRequest = false } = {}) {
  const opt = setting.payment_options || 'invoice';
  if (opt === 'invoice' || pricing.mode !== 'prices') return null;
  if (setting.mode === 'request' && !forRequest) return null;
  const online = paymentProviders();
  if (!online.length) return null;
  // limit: über diesem Betrag geht es nur auf Rechnung (over invoice) bzw. nur als Anfrage (over request)
  return { online, invoice: opt === 'both', limit: onlineLimit() };
}
const withNote = (choices, lang) => (choices && choices.limit ? { ...choices, limitNote: limitNote(choices.limit, lang) } : choices);
// Technische Obergrenze; die Buchungsart kann eine kleinere Höchstzahl je Buchung haben (ctx.maxPerBooking)
const MAX_PARTICIPANTS = settings.HARD_MAX;

/** Anreden für das Formular: [{ key, label }] oder null (Modul aus) */
const salutationOptions = (lang) => require('../salutations/salutations.service').options(lang);

/** Pflichtangaben einer Buchungsart; admin: Verwaltung muss nichts davon angeben */
function requiredFor(s, salutations, admin = false) {
  if (admin || !s) return { salutation: false, company: false, participant_email: false };
  return { salutation: !!s.salutation_required && !!salutations, company: !!s.company_required, participant_email: !!s.participant_email_required };
}
// Dieselbe Prüfung wie beim Versand: eine einzelne Adresse, ohne Umlaute in der Domain
const { isAddress } = require('../../lib/mailer');
const EMAIL_RE = { test: isAddress };

/* ---------- Termin und Preise ---------- */

/** Preise eines Termins für die Buchung (alle öffentlichen Einzelpreise, nicht zusammengefasst) */
async function pricingFor(occurrenceId, { publicOnly = true, lang = i18n.MAIN } = {}) {
  if (!modules.isEnabled('pricing')) return { mode: null, options: [] };
  const pricing = modules.all().find((m) => m.name === 'pricing');
  const ext = pricing && pricing.extensionsFor('event');
  if (!ext) return { mode: null, options: [] };
  const p = (await ext.childPricing([occurrenceId], { publicOnly, summarize: false, lang }))[occurrenceId];
  if (!p) return { mode: null, options: [] };
  const options = p.mode === 'prices' ? p.prices.map((x) => ({
    key: `${x.group.key}|${x.location ? x.location.id : ''}`,
    label: `${x.group.label}${x.location ? ' · ' + x.location.name : ''}: ${x.is_from ? i18n.t(lang, 'pricing.from_prefix') : ''}${x.amount_text} ${x.unit_label}`,
    price: x,
  })) : [];
  return { mode: p.mode, options };
}

/**
 * Alles, was das Buchungsformular eines Termins braucht. Wirft 404, wenn der Termin nicht
 * öffentlich ist oder nicht in dieser App gebucht wird.
 * admin: Buchung durch die Verwaltung. Auch für Termine, die nicht öffentlich oder nicht (mehr) buchbar sind,
 * immer als bestätigte Buchung, mit allen Preisen (auch nicht öffentlichen), ohne Online-Zahlung und Zustimmung.
 */
async function formContext(occurrenceId, { admin = false, lang = null } = {}) {
  // Öffentlich in der Sprache der Anfrage, die Verwaltung deutsch
  lang = admin ? i18n.MAIN : i18n.pick(lang);
  const o = await occRepo.findById(occurrenceId);
  if (!o) throw new HttpError(404, 'Termin nicht gefunden');
  if (!admin && (!['published', 'cancelled'].includes(o.status) || o.event_status !== 'published')) throw new HttpError(404, 'Termin nicht gefunden');
  await occService.hydrate([o]);
  if (lang !== i18n.MAIN) {
    const t = (await require('../events/events.service').tr.forLang([o.event_id], lang))[o.event_id];
    if (t && t.title) o.event_title = t.title;
  }
  const s = (await settings.resolve([o.id]))[o.id];
  if (!admin && !['direct', 'request'].includes(s.mode)) throw new HttpError(404, 'Dieser Termin wird hier nicht gebucht.');
  const counts = (await repo.seatCounts([o.id]))[o.id];
  const availability = settings.availability(o, counts);
  const isRequest = !admin && s.mode === 'request';
  // Direkt buchen mit Freigabe: neue Buchungen stehen auf „eingegangen“, bis das Team sie freigibt (die Verwaltung bucht immer bestätigt)
  const needsApproval = !admin && s.mode === 'direct' && !!s.approval_required;
  const quantity = s.participant_mode === 'quantity';
  const open = admin ? o.status !== 'cancelled'
    : isRequest ? !['cancelled', 'past', 'unpublished', 'closed', 'not_yet_open'].includes(availability.state) : availability.can_book;
  const pricing = await pricingFor(o.id, { publicOnly: !admin, lang });
  const salutations = await salutationOptions(lang);
  const legal = await legalUrls(lang);
  const offer = await addons.form(addonCtx.contextFor(o, { quantity, external: pricing.mode === 'external', admin, lang }));
  // Kostenloser Termin mit Zusätzen, die etwas kosten: Adresse und Zahlung nur, wenn einer gewählt wird
  const extraPaid = pricing.mode === 'free' && !!offer && offer.priced;
  const paid = extraPaid ? { mode: 'prices' } : pricing;
  return {
    addons: offer, extraPaid,
    occurrence: o, setting: s, lang, isRequest, needsApproval, quantity,
    // Freigabe notwendig: Hinweise aus „Texte und Links“ (HTML oder null)
    approvalHints: needsApproval ? { form: await hintHtml('booking_approval', lang, 'form.approval_note'), online: await hintHtml('booking_approval_online', lang, 'form.approval_pay_note') } : null, availability, open, admin,
    salutations, required: requiredFor(s, salutations, admin), maxPerBooking: settings.maxPerBooking(s),
    privacyUrl: admin ? null : legal.privacy,
    intro: admin ? null : await introText('booking_intro', lang, { deadline: availability.closes_at ? require('../../lib/time').formatInZone(availability.closes_at, o.timezone, lang) : null }),
    counts,
    pricing,
    payment: admin || availability.state === 'waitlist' ? null : withNote(paymentChoices(s, paid), lang),
    // Gutschein- bzw. Rabattcode möglich (Modul vouchers, nur wenn es Preise gibt)
    acceptsVoucher: !!vouchers() && paid.mode === 'prices' && await vouchers().anyRedeemable(),
    holdMinutes: holdMinutes(),
    // Nur Anzahl: keine Personen, also keine Abfragen je Person; Fragen je Buchung schon
    sections: await extensions.formSections(o, { persons: !quantity, admin }),
    countries: countries.options(config.booking.topCountries, lang),
    termsUrl: admin ? null : legal.terms,
    currency: config.currency,
    defaultCountry: config.booking.defaultCountry,
  };
}

/** Adressen von Teilnahmebedingungen und Datenschutzerklärung: Links terms/privacy (Modul site-content), sonst .env */
async function legalUrls(lang) {
  const site = require('../site-content/site-content.service');
  return {
    terms: (await site.linkUrl('terms', lang)) || config.booking.termsUrl,
    privacy: (await site.linkUrl('privacy', lang)) || config.booking.privacyUrl,
  };
}

/** Einleitungstext (Modul site-content) mit Platzhaltern, für die eigenen Formulare; null ohne Text */
async function introText(key, lang, values = {}) {
  const site = require('../site-content/site-content.service');
  if (!site.isEnabled()) return null;
  return site.fill((await site.texts(lang))[key], values);
}

/**
 * Hinweis aus „Texte und Links“ (Modul site-content) als HTML; dort leer = kein Hinweis (null).
 * Ohne das Modul der mitgelieferte Text fallbackKey.
 */
async function hintHtml(key, lang, fallbackKey) {
  const site = require('../site-content/site-content.service');
  if (site.isEnabled()) return (await site.texts(lang))[key] || null;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<p>${esc(i18n.t(lang, fallbackKey))}</p>`;
}

/** Hinweise zu einer Buchung, die auf die Freigabe wartet: { thanks, note, online } */
async function receivedHints(lang) {
  return {
    thanks: await hintHtml('booking_received_thanks', lang, 'page.thanks_received'),
    note: await hintHtml('booking_received', lang, 'page.received_note'),
    online: await hintHtml('booking_received_online', lang, 'page.received_pay_later'),
  };
}

/* ---------- Eingaben ---------- */

/** Indizes der Teilnehmenden-Zeilen p<i>_first in Reihenfolge */
function participantIndexes(body) {
  return Object.keys(body).map((k) => /^p(\d+)_first$/.exec(k)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => a - b);
}

/** Rohdaten fürs Formular (nach Fehlern zurück) */
function echo(body) {
  const rows = participantIndexes(body).map((i) => ({
    index: i, salutation: body[`p${i}_salutation`] || '', first: body[`p${i}_first`] || '', last: body[`p${i}_last`] || '', email: body[`p${i}_email`] || '', price: body[`p${i}_price`] || '',
  }));
  return { ...body, submitted: true, participantRows: rows };
}

function emptyForm(ctx) {
  return { country: ctx.defaultCountry, self: '1', participantRows: [] };
}

/**
 * Formular lesen und prüfen. → { booker, participants, choices, errors }
 * participants: [{ index, first_name, last_name, email, is_booker, price }] (price = Schlüssel der Preisauswahl)
 */
function readBooking(body, ctx) {
  const r = readPersons(body, ctx);
  const { errors } = r;
  const T = (key) => i18n.t(ctx.lang, key);
  r.participants.forEach((p) => { p.id = crypto.randomUUID(); });
  const groupOf = (key) => (key ? key.split('|')[0] : null);
  const first = (r.tickets || r.participants).find((x) => x.price);
  // Zusätze: je Person zum Preis ihrer Gruppe, sonst zu dem der ersten
  r.addons = addons.choose(ctx.addons, body, {
    participants: r.participants.map((p) => ({ index: p.index, id: p.id, group: groupOf(p.price) })), quantity: r.quantity, group: groupOf(first && first.price),
  });
  if (r.addons.errors.addons) errors.addons = r.addons.errors.addons;
  const extra = ctx.extraPaid && r.addons.sum > 0;
  // Rechnungsadresse nur nötig, wenn etwas zu zahlen ist
  if (ctx.pricing.mode === 'prices' || extra) for (const f of ['street', 'postal_code', 'city']) if (!r.booker[f]) errors[f] = T(`booking.err.${f}`);
  r.payWith = ctx.extraPaid && !extra ? null : readPayment(body, ctx, errors);
  r.byInvoice = !!ctx.payment && text(body.payment) === 'invoice';
  return r;
}

/** Buchende und teilnehmende Personen bzw. Anzahl */
function readPersons(body, ctx) {
  const errors = {};
  const T = (key, vars) => i18n.t(ctx.lang, key, vars);
  const b = {};
  for (const f of ['first_name', 'last_name', 'email', 'phone', 'company', 'street', 'postal_code', 'city', 'country', 'vat_id', 'message'])
    b[f] = text(body[f]);
  const req = ctx.required || {};
  // Anrede: nur Schlüssel aus der Liste (Modul salutations); ohne Modul wird nichts gespeichert
  const salutationKeys = ctx.salutations ? ctx.salutations.map((x) => x.key) : null;
  const readSalutation = (raw, errKey, required, msg) => {
    const v = text(raw);
    if (!salutationKeys) return null;
    if (v && !salutationKeys.includes(v)) { errors[errKey] = T('booking.err.salutation_invalid'); return null; }
    if (!v && required) errors[errKey] = msg;
    return v || null;
  };
  b.salutation = readSalutation(body.salutation, 'salutation', req.salutation, T('booking.err.salutation'));
  if (req.company && !b.company) errors.company = T('booking.err.company');
  if (!b.first_name) errors.first_name = T('booking.err.first_name');
  if (!b.last_name) errors.last_name = T('booking.err.last_name');
  if (!b.email) errors.email = T('booking.err.email');
  else if (!EMAIL_RE.test(b.email)) errors.email = T('booking.err.email_invalid');
  if (b.country) {
    b.country = b.country.toUpperCase();
    if (!countries.isCountry(b.country)) errors.country = T('booking.err.country');
  }
  const limits = { first_name: 100, last_name: 100, email: 320, phone: 50, company: 200, street: 200, postal_code: 20, city: 100, vat_id: 30, message: 5000 };
  for (const k of Object.keys(lengthErrors(b, limits))) errors[k] = T('booking.err.max_chars', { max: limits[k] });

  const options = ctx.pricing.options;
  const pickPrice = (raw, key) => {
    if (!options.length) return null;
    if (options.length === 1) return options[0].key;
    if (!raw) { errors[key] = T('booking.err.price_choose'); return null; }
    if (!options.some((o) => o.key === raw)) { errors[key] = T('booking.err.price_invalid'); return null; }
    return raw;
  };

  const voucherCode = text(body.voucher_code);
  if (ctx.quantity) {
    const tickets = readTickets(body, ctx, errors);
    if (ctx.termsUrl && body.terms !== '1') errors.terms = T('booking.err.terms');
    if (ctx.privacyUrl && body.privacy !== '1') errors.privacy = T('booking.err.privacy');
    return { booker: b, participants: [], tickets, quantity: tickets.reduce((s, t) => s + t.count, 0), voucherCode, errors };
  }

  const participants = [];
  if (body.self === '1') {
    participants.push({ index: 'self', salutation: b.salutation, first_name: b.first_name, last_name: b.last_name, email: b.email, is_booker: true, price: pickPrice(text(body.self_price), 'self_price') });
  }
  for (const i of participantIndexes(body)) {
    const p = { index: i, first_name: text(body[`p${i}_first`]), last_name: text(body[`p${i}_last`]), email: text(body[`p${i}_email`]), is_booker: false };
    if (!p.first_name && !p.last_name && !p.email && !ctx.draft) continue; // leere Zeile
    const key = `p${i}`;
    p.salutation = readSalutation(body[`p${i}_salutation`], key, req.salutation, T('booking.err.participant_salutation'));
    // Ein Fehler je Person: Name, E-Mail, Länge, sonst der Fehler der Anrede (schon gesetzt)
    const personError = !p.first_name || !p.last_name ? T('booking.err.participant_name')
      : !p.email && req.participant_email ? T('booking.err.participant_email')
        : p.email && !EMAIL_RE.test(p.email) ? T('booking.err.email_invalid')
          : Object.keys(lengthErrors(p, { first_name: 100, last_name: 100, email: 320 })).length ? T('booking.err.participant_long') : null;
    if (personError) errors[key] = personError;
    p.price = pickPrice(text(body[`p${i}_price`]), key);
    participants.push(p);
  }
  if (!participants.length) errors.participants = T('booking.err.participants_none');
  const max = ctx.maxPerBooking || MAX_PARTICIPANTS;
  if (participants.length > max) errors.participants = T('booking.err.participants_max', { max });
  if (ctx.termsUrl && body.terms !== '1') errors.terms = T('booking.err.terms');
  if (ctx.privacyUrl && body.privacy !== '1') errors.privacy = T('booking.err.privacy');
  return { booker: b, participants, tickets: null, quantity: participants.length, voucherCode, errors };
}

/** Gewählte Zahlungsart: Schlüssel des Anbieters oder null (auf Rechnung) */
function readPayment(body, ctx, errors) {
  const p = ctx.payment;
  if (!p) return null;
  const raw = text(body.payment);
  if (raw === 'invoice' && (p.invoice || p.limit)) return null; // ob der Betrag dafür hoch genug ist, prüft create
  if (raw && p.online.some((x) => x.key === raw)) return raw;
  if (!raw && !p.invoice && p.online.length === 1) return p.online[0].key;
  errors.payment = i18n.t(ctx.lang, 'booking.err.payment');
  return null;
}

/** Feldname der Anzahl je Preis (ein Feld, wenn es höchstens einen Preis gibt) */
const qtyField = (ctx, key) => (ctx.pricing.options.length > 1 ? `qty_${key}` : 'quantity');

/** Nur Anzahl: [{ price, count }] je gewähltem Preis */
function readTickets(body, ctx, errors) {
  const options = ctx.pricing.options;
  const keys = options.length > 1 ? options.map((o) => o.key) : [options.length ? options[0].key : null];
  const tickets = [];
  for (const key of keys) {
    const raw = text(body[qtyField(ctx, key)]);
    if (!raw) continue;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) { errors.quantity = i18n.t(ctx.lang, 'booking.err.quantity_int'); continue; }
    if (n) tickets.push({ price: key, count: n });
  }
  const sum = tickets.reduce((s, t) => s + t.count, 0);
  if (!errors.quantity && !sum) errors.quantity = i18n.t(ctx.lang, 'booking.err.quantity_none');
  const max = ctx.maxPerBooking || MAX_PARTICIPANTS;
  if (sum > max) errors.quantity = i18n.t(ctx.lang, 'booking.err.quantity_max', { max });
  return tickets;
}

/* ---------- Preise einfrieren ---------- */

/**
 * Positionen aus den gewählten Preisen. Pauschale Preise zählen einmal je Buchung.
 * participantIds: IDs in der Reihenfolge von participants
 */
function buildItems(participants, participantIds, pricing, lang = i18n.MAIN) {
  const T = (key, vars) => i18n.t(lang, key, vars);
  const items = [];
  const flatDone = new Set();
  participants.forEach((p, i) => {
    const opt = pricing.options.find((o) => o.key === p.price);
    const name = [p.first_name, p.last_name].filter(Boolean).join(' ');
    const label = name ? T('booking.item.participation', { name }) : T('booking.item.participation_plain');
    const base = { id: crypto.randomUUID(), kind: 'participation', participant_id: participantIds[i], quantity: 1, persons: 1 };
    if (!opt) {
      // kostenlos oder Preis offen (auf Anfrage, kein Preismodul)
      const free = pricing.mode === 'free';
      items.push({ ...base, label, unit_amount_cents: free ? 0 : null, total_cents: free ? 0 : null });
      return;
    }
    const x = opt.price;
    if (x.unit === 'flat') {
      if (flatDone.has(opt.key)) return;
      flatDone.add(opt.key);
    }
    items.push({
      ...base,
      participant_id: x.unit === 'flat' ? null : participantIds[i],
      label: x.unit === 'flat' ? T('booking.item.flat', { group: x.group.label }) : label,
      price_option: opt.key, price_group_key: x.group.key, price_group_label: x.group.label,
      location_id: x.location ? x.location.id : null, location_name: x.location ? x.location.name : null,
      unit: x.unit, quantity: x.quantity, unit_amount_cents: x.amount, total_cents: x.total, tax_rate: x.tax_rate,
    });
  });
  return items;
}

/** Positionen bei „nur Anzahl“: eine je gewähltem Preis, pauschale Preise einmal */
function buildTicketItems(tickets, pricing, lang = i18n.MAIN) {
  const T = (key, vars) => i18n.t(lang, key, vars);
  return tickets.map((t) => {
    const opt = pricing.options.find((o) => o.key === t.price);
    const base = { id: crypto.randomUUID(), kind: 'participation', participant_id: null, quantity: 1, persons: t.count };
    if (!opt) {
      const free = pricing.mode === 'free';
      return { ...base, label: T('booking.item.participation_plain'), unit_amount_cents: free ? 0 : null, total_cents: free ? 0 : null };
    }
    const x = opt.price;
    const flat = x.unit === 'flat';
    return {
      ...base, label: flat ? T('booking.item.flat', { group: x.group.label }) : T('booking.item.participation', { name: x.group.label }),
      price_option: opt.key, price_group_key: x.group.key, price_group_label: x.group.label,
      location_id: x.location ? x.location.id : null, location_name: x.location ? x.location.name : null,
      unit: x.unit, quantity: x.quantity, unit_amount_cents: x.amount, total_cents: flat ? x.total : x.total * t.count, tax_rate: x.tax_rate,
    };
  });
}

/** Summe; null, sobald eine Position keinen Preis hat */
const totalOf = (items) => (items.some((it) => it.total_cents == null) ? null : items.reduce((s, it) => s + it.total_cents, 0));

/** Steuer je Satz aus Bruttobeträgen: [{ rate, gross, tax }] */

/* ---------- Anlegen ---------- */

const newToken = () => crypto.randomBytes(32).toString('base64url');

/** Adresse der Seite einer Buchung für die Buchenden: eigenes Frontend (BOOKING_PAGE_URL) oder diese App */
const pageUrl = (token) => (config.booking.pageUrl
  ? config.booking.pageUrl.replace('{token}', encodeURIComponent(token))
  : `${config.publicUrl}/buchung/${token}`);

/**
 * Angaben lesen und prüfen, ohne etwas anzulegen → { id, ctx, r, ext, errors, items, gross, voucher, extra, … } für place.
 * errors enthält auch, dass der Termin nicht (mehr) buchbar ist (closed). voucher false: Den Code verrechnet jemand anderes (Warenkorb)
 */
async function prepare(occurrenceId, body, { admin = false, files = [], json = null, lang = null, ip = null, voucher: useVoucher = true, draft = false } = {}) {
  const ctx = await formContext(occurrenceId, { admin, lang });
  ctx.draft = draft; // Warenkorb: Personen zählen schon, bevor ihre Namen da sind
  const T = (key, vars) => i18n.t(ctx.lang, key, vars);
  files = [...files];
  if (json) extensions.fromJson(json, body, files, ctx.sections);
  if (json) addons.fromJson(json, body, ctx.addons);
  const closed = ctx.open ? null : admin ? 'Der Termin ist abgesagt.' : T(ctx.availability.state === 'full' ? 'booking.err.full' : ctx.isRequest ? 'booking.err.request_closed' : 'booking.err.not_bookable');
  const bot = !!text(body.bk_hp); // Falle für Bots
  const id = crypto.randomUUID();
  if (closed || bot) return { id, ctx, closed, errors: { booking: closed || T('booking.err.rejected') } };
  const r = readBooking(body, ctx);
  const ext = await extensions.read(body, { occurrence: ctx.occurrence, participants: r.participants, files, lang: ctx.lang, admin: !!ctx.admin }, ctx.sections);
  const errors = extensions.mergeErrors({ ...r.errors }, ext.errors);
  // Gutschein- bzw. Rabattcode (Modul vouchers): hier schon prüfen, damit alle Fehler auf einmal kommen
  const vs = useVoucher && r.voucherCode ? vouchers() : null;
  let voucher = null;
  if (useVoucher && r.voucherCode) {
    try {
      if (!ctx.acceptsVoucher) throw new ValidationError({ voucher_code: T(vs ? 'voucher.err.no_prices' : 'voucher.err.disabled') });
      voucher = await vs.check(r.voucherCode, { email: r.booker.email, eventId: ctx.occurrence.event_id, lang: ctx.lang, ip });
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      extensions.mergeErrors(errors, err.errors);
    }
  }
  const participantIds = r.participants.map((p) => p.id);
  let items = r.tickets ? buildTicketItems(r.tickets, ctx.pricing, ctx.lang) : buildItems(r.participants, participantIds, ctx.pricing, ctx.lang);
  const extra = r.addons.rows;
  items.push(...extra.filter((x) => x.status === 'active').map((x) => addons.line(x)));
  const gross = voucher ? vs.grossOf(items) : null;
  if (voucher && !Object.keys(errors).length && voucher.kind === 'discount' && voucher.min_total_cents && gross != null && gross < voucher.min_total_cents) {
    errors.voucher_code = T('voucher.err.min_total', { amount: money(voucher.min_total_cents, ctx.lang) });
  }
  if (voucher) items = vs.applyDiscount(items, voucher, ctx.lang);
  return { id, ctx, closed: null, r, ext, errors, items, gross, voucher, vs, extra, participantIds };
}

/**
 * Buchung oder Anfrage anlegen. → { id, token, status }
 * opts: { source: 'public' | 'api' | 'admin', files: Uploads (multer) }
 * API: json = die Buchung als JSON (body kommt aus bodyFromJson); Erweiterungen übersetzen ihre Teile daraus
 * Verwaltung (source admin): user, allowOverbooking, notify (Bestätigung an die Person), note (interne Notiz)
 * Warenkorb: cart true (gemeinsame Mail); review true: zuerst Freigabe, auch wenn der Termin direkt buchbar ist
 */
async function create(occurrenceId, body, opts = {}) {
  const { source = 'public', user = null, notify = true } = opts;
  const p = await prepare(occurrenceId, body, { ...opts, admin: source === 'admin' });
  if (Object.keys(p.errors).length) throw new ValidationError(p.errors);
  const result = await addons.inLine(p.extra, () => withTransaction((conn) => place(conn, p, opts)));
  await events.emit('booking.created', { id: result.id, status: result.status, source, notify, userId: user ? user.id : null, ...(opts.cart ? { cart: true } : {}) });
  if (result.status === 'confirmed') await events.emit('order.confirmed', { id: result.id, itemId: result.id, notify, userId: user ? user.id : null, ...(opts.cart ? { cart: true } : {}) });
  return result;
}

/**
 * Vorbereitete Buchung (prepare) in der Transaktion anlegen: Plätze und Zusätze prüfen, Preis und Zahlung festhalten.
 * into: { orderId, status: pending | confirmed, hold_until } → nur die Position, in diesen Auftrag; Kunde, Gutschein und Zahlung führt er selbst
 */
async function place(conn, p, { source = 'public', user = null, allowOverbooking = false, note = null, review = false, into = null } = {}) {
  const { id, ctx, r, ext, extra, items, gross, vs, participantIds } = p;
  let { voucher } = p;
  const admin = source === 'admin';
  const T = (key, vars) => i18n.t(ctx.lang, key, vars);
  const o = ctx.occurrence;
  const token = newToken();
  const need = r.quantity;
  const total = totalOf(items);
  await addons.lock(conn, extra);
  await repo.lockOccurrence(conn, o.id);
  // Code gesperrt erneut prüfen (gleichzeitige Buchungen, Höchstzahl der Einlösungen)
  if (voucher) voucher = await vs.check(r.voucherCode, { email: r.booker.email, eventId: o.event_id, total: gross, lang: ctx.lang, conn });
  const counts = (await repo.seatCounts([o.id], conn))[o.id];
  let status;
  if (ctx.isRequest) status = 'requested';
  else {
    const left = o.capacity ? o.capacity - counts.taken : Infinity;
    if (need <= left || (admin && allowOverbooking)) status = ctx.needsApproval ? 'received' : 'confirmed';
    else if (admin) throw new ValidationError({ booking: `Nicht genug Plätze frei (${Math.max(0, left)} frei, ${need} benötigt). Zum Überbuchen „Überbuchung zulassen“ anhaken.` });
    else if (o.waitlist_enabled && left <= 0) status = 'waitlisted';
    else if (left > 0) throw new ValidationError({ participants: left === 1 ? T('booking.err.seats_left_one') : T('booking.err.seats_left', { n: left }) });
    else throw new ValidationError({ booking: T('booking.err.full') });
  }
  if (review && status === 'confirmed') status = 'received';
  if (into && status !== 'confirmed') throw new ValidationError({ booking: T(ctx.isRequest || status === 'received' ? 'cart.err.changed' : 'booking.err.full') });
  // Anfrage und Warteliste belegen noch nichts
  if (['received', 'confirmed'].includes(status)) await addons.check(conn, { itemId: id, rows: extra, periods: addonCtx.periodsOf(o), force: admin && allowOverbooking, lang: ctx.lang });
  // Wertgutschein: gleich anrechnen, wenn die Buchung zu zahlen ist (Anfrage, Warteliste: erst bei der Bestätigung)
  let cover = voucher && voucher.kind === 'value' && status === 'confirmed' && total > 0 ? Math.min(voucher.balance_cents, total) : 0;
  let due = total == null ? null : total - cover;
  // Grenze für Online-Zahlung: darüber nur auf Rechnung, je nach Einstellung erst nach Freigabe
  const over = !into && !review && ctx.payment && due > 0 ? overLimit(due) : null;
  if (over && r.payWith) throw new ValidationError({ payment: limitNote(over, ctx.lang, { exceeded: true }) });
  if (!into && !review && ctx.payment && due > 0 && r.byInvoice && !over && !ctx.payment.invoice) throw new ValidationError({ payment: limitNote(onlineLimit(), ctx.lang) });
  if (over && over.over === 'request' && status === 'confirmed') { status = 'received'; cover = 0; due = total; } // Gutschein erst bei der Bestätigung
  // Online bezahlen: Plätze halten, bestätigt wird mit der Zahlung
  const online = !into && status === 'confirmed' && r.payWith && due > 0;
  if (online) status = 'pending';
  if (into) ({ status } = into);
  // Eingegangen (Freigabe notwendig): gewählte Online-Zahlung merken, bezahlt wird nach der Freigabe
  const payLater = status === 'received' && r.payWith && total > 0;
  const byVoucher = cover > 0 && !(due > 0);
  const booking = {
    ...r.booker, quantity: need, number: into ? null : await orders.newNumber(conn), access_token: token,
    occurrence_id: o.id, event_id: o.event_id, kind: ctx.isRequest ? 'request' : 'booking', status,
    price_fixed_at: ctx.isRequest ? ctx.setting.price_fixed_at : 'booking',
    currency: config.currency, total_cents: total,
    voucher_id: voucher ? voucher.id : null, voucher_code: voucher ? voucher.code : null, voucher_cents: cover,
    payment_method: ctx.pricing.mode === 'external' ? 'external' : online || payLater ? 'online' : byVoucher ? 'voucher' : 'invoice', payment_provider: online || payLater ? r.payWith : null,
    hold_until: into ? into.hold_until : online ? holdUntil() : null,
    payment_status: (status === 'confirmed' || status === 'received' || online) && total > 0 ? (byVoucher ? 'paid' : 'open') : 'none',
    paid_at: byVoucher ? new Date() : null,
    terms_accepted_at: ctx.termsUrl ? new Date() : null, privacy_accepted_at: ctx.privacyUrl ? new Date() : null, source, lang: ctx.lang,
    confirmed_at: status === 'confirmed' ? new Date() : null,
  };
  await repo.insert(conn, id, booking, into && into.orderId);
  if (cover) await vs.redeem(conn, voucher.id, id, cover, user ? user.id : null);
  await repo.insertParticipants(conn, id, r.participants.map((p, i) => ({ ...p, id: participantIds[i] })));
  await repo.replaceItems(conn, id, items);
  await addons.insert(conn, id, extra);
  await extensions.save(conn, { id, ...booking, occurrence: o }, participantIds, ext.values);
  if (admin) await repo.update(conn, id, { internal_note: note ? note.slice(0, 5000) : null }, user ? user.id : null);
  return { id, token, status, number: booking.number, provider: booking.payment_provider };
}

/* ---------- Anfrage ohne Termin ---------- */

/**
 * Formular einer Anfrage ohne Termin: Veranstaltung (veröffentlicht, Einstellung erlaubt es), Sprache.
 * Abgefragt werden die buchende Person, die Anzahl der Personen und eine Nachricht (z. B. Wunschzeitraum).
 */
async function eventRequestContext(slugOrId, { lang = null } = {}) {
  lang = i18n.pick(lang);
  const eventsRepo = require('../events/events.repository');
  let ev = await eventsRepo.findPublishedBySlug(String(slugOrId));
  if (!ev) {
    const byId = await eventsRepo.findById(String(slugOrId));
    ev = byId && byId.status === 'published' ? byId : null;
  }
  if (!ev) throw new HttpError(404, 'Veranstaltung nicht gefunden');
  const s = (await repo.eventSettings([ev.id]))[ev.id];
  if (!settings.allowsEventRequests(s)) throw new HttpError(404, 'Diese Veranstaltung lässt sich nicht ohne Termin anfragen.');
  const event = { ...ev };
  if (lang !== i18n.MAIN) {
    const t = (await require('../events/events.service').tr.forLang([ev.id], lang))[ev.id];
    if (t && t.title) event.title = t.title;
  }
  const salutations = await salutationOptions(lang);
  const legal = await legalUrls(lang);
  return {
    intro: await introText('request_intro', lang),
    event, lang, setting: s, eventRequest: true, isRequest: true, quantity: true, open: true, minQuantity: s.event_request_min || 1,
    salutations, required: requiredFor(s, salutations), maxPerBooking: settings.maxPerBooking(s), privacyUrl: legal.privacy,
    pricing: { mode: null, options: [] }, payment: null, sections: [],
    countries: countries.options(config.booking.topCountries, lang),
    termsUrl: legal.terms, currency: config.currency, defaultCountry: config.booking.defaultCountry,
  };
}

/** Anfrage ohne Termin lesen und prüfen → { ctx, r } (r.errors) */
async function readEventRequest(slugOrId, body, lang) {
  const ctx = await eventRequestContext(slugOrId, { lang });
  const T = (key, vars) => i18n.t(ctx.lang, key, vars);
  if (text(body.bk_hp)) throw new ValidationError({ booking: T('booking.err.rejected') }); // Falle für Bots
  const r = readBooking(body, ctx);
  // Mindestanzahl Personen (Einstellung der Veranstaltung)
  if (!r.errors.quantity && r.quantity < ctx.minQuantity) r.errors.quantity = T('erq.err.min', { min: ctx.minQuantity });
  return { ctx, r };
}

/** Prüfen, ohne etwas anzulegen: Fehler und Texte für eine Zusammenfassung, aufgebaut wie POST /api/cart/check */
async function checkEventRequest(slugOrId, body, { lang = null } = {}) {
  const { ctx, r } = await readEventRequest(slugOrId, body, lang);
  const T = (key) => i18n.t(ctx.lang, key);
  return {
    ready: !Object.keys(r.errors).length, errors: r.errors,
    summary: {
      title: ctx.event.title, persons_label: T('erq.persons'), quantity: r.errors.quantity ? null : r.quantity,
      note: T('erq.note'), button: T('form.submit.request'), terms_url: ctx.termsUrl, privacy_url: ctx.privacyUrl,
    },
  };
}

/** Anfrage ohne Termin anlegen → { id, token, status, number } */
async function createEventRequest(slugOrId, body, { source = 'public', lang = null } = {}) {
  const { ctx, r } = await readEventRequest(slugOrId, body, lang);
  if (Object.keys(r.errors).length) throw new ValidationError(r.errors);
  const id = crypto.randomUUID();
  const token = newToken();
  const items = buildTicketItems(r.tickets, ctx.pricing, ctx.lang);
  const result = await withTransaction(async (conn) => {
    const booking = {
      ...r.booker, quantity: r.quantity, number: await orders.newNumber(conn), access_token: token,
      occurrence_id: null, event_id: ctx.event.id, kind: 'request', status: 'requested', price_fixed_at: 'confirmation',
      currency: config.currency, total_cents: null, payment_method: 'invoice', payment_status: 'none',
      terms_accepted_at: ctx.termsUrl ? new Date() : null, privacy_accepted_at: ctx.privacyUrl ? new Date() : null, source, lang: ctx.lang,
    };
    await repo.insert(conn, id, booking);
    await repo.replaceItems(conn, id, items);
    return { id, token, status: 'requested', number: booking.number };
  });
  await events.emit('booking.created', { id: result.id, status: result.status, source, notify: true, userId: null, eventRequest: true });
  return result;
}

/* ---------- Verwaltung ---------- */

async function getOr404(id) {
  const b = await repo.findById(id);
  if (!b) throw new HttpError(404, 'Buchung nicht gefunden');
  return b;
}

/** Buchung samt Teilnehmenden, Positionen und Summen */
async function details(b) {
  const participants = await repo.participantsFor(b.id);
  const cancelledParticipants = await repo.participantsFor(b.id, { cancelled: true });
  const items = await repo.itemsFor(b.id);
  // Eingelöster Code mit aktuellem Restguthaben (Modul vouchers)
  const voucher = b.voucher_id ? await voucherSvc().forOrder(b) : null;
  return { booking: b, participants, cancelledParticipants, items, taxes: taxBreakdown(items), total: b.total_cents, due: dueOf(b), voucher };
}

/** Preise neu berechnen (Anfrage mit „Preis gilt bei Bestätigung“) */
async function repriceItems(b, participants, items) {
  const lang = i18n.pick(b.lang);
  const pricing = await pricingFor(b.occurrence_id, { lang });
  const choice = (p) => {
    const old = p.item || items.find((it) => it.participant_id === p.id) || items.find((it) => !it.participant_id);
    const key = old && old.price_option;
    if (pricing.options.some((o) => o.key === key)) return key;
    // Preis gibt es nicht mehr: derselbe Gruppen-Schlüssel an einem anderen Ort, sonst der günstigste
    const group = key ? key.split('|')[0] : null;
    const same = pricing.options.filter((o) => o.key.startsWith(group + '|'));
    const pool = same.length ? same : pricing.options;
    return pool.length ? pool.reduce((a, c) => (c.price.total < a.price.total ? c : a)).key : null;
  };
  if (!participants.length) {
    // Nur Anzahl: je bisheriger Position derselbe Preis (oder Ersatz) mit derselben Anzahl
    const tickets = [];
    for (const it of items) {
      const price = choice({ item: it });
      const t = tickets.find((x) => x.price === price);
      if (t) t.count += it.persons; else tickets.push({ price, count: it.persons });
    }
    return buildTicketItems(tickets, pricing, lang);
  }
  const ps = participants.map((p) => ({ ...p, price: choice(p) }));
  return buildItems(ps, participants.map((p) => p.id), pricing, lang);
}

/**
 * Termin zuweisen (Anfrage ohne Termin) oder ändern, solange die Anfrage offen ist. Nur Termine derselben
 * Veranstaltung, nicht abgesagt. Ohne festen Preis wird er bei der Bestätigung berechnet.
 */
async function assignOccurrence(id, occurrenceId, user) {
  const b = await getOr404(id);
  if (!['requested', 'waitlisted'].includes(b.status)) throw new ValidationError({ occurrence: 'Einen Termin zuweisen lässt sich nur bei offenen Anfragen.' });
  const o = occurrenceId ? await occRepo.findById(occurrenceId) : null;
  if (!o || o.event_id !== b.event_id) throw new ValidationError({ occurrence: 'Bitte einen Termin dieser Veranstaltung wählen.' });
  if (o.status === 'cancelled') throw new ValidationError({ occurrence: 'Dieser Termin ist abgesagt.' });
  const v = { occurrence_id: o.id };
  if (b.total_cents == null) v.price_fixed_at = 'confirmation';
  await withTransaction((conn) => repo.update(conn, id, v, user.id));
  await events.emit('booking.occurrence_assigned', { id, occurrenceId: o.id, from: b.occurrence_id, userId: user.id });
}

/** Termine, die einer Anfrage zugewiesen werden können: kommende, nicht abgesagte derselben Veranstaltung */
async function assignableOccurrences(b) {
  const list = await occRepo.list({ eventIds: [b.event_id], when: 'upcoming' });
  return list.filter((o) => o.status !== 'cancelled');
}

/** Meldung zum Bestand unter einem anderen Feld */
const asAction = (key, more = '') => (err) => { throw err instanceof ValidationError && err.errors.addons ? new ValidationError({ [key]: err.errors.addons + more }) : err; };

/** opts: { allowOverbooking, notify: Person benachrichtigen (Vorgabe ja) } */
async function confirm(id, { allowOverbooking = false, notify = true } = {}, user) {
  const b = await getOr404(id);
  if (flow.isManaged(b)) throw new ValidationError({ action: `Diese Buchung gehört zum Auftrag ${b.number} mit gemeinsamer Zahlung. Bitte dort bestätigen.` });
  if (!['received', 'requested', 'waitlisted', 'pending', 'expired'].includes(b.status)) throw new ValidationError({ action: 'Nur eingegangene Buchungen, Anfragen, Wartelisten- und offene Buchungen lassen sich bestätigen.' });
  if (!b.occurrence_id) throw new ValidationError({ action: 'Bitte zuerst einen Termin zuweisen.' });
  const participants = await repo.participantsFor(id);
  let items = (await repo.itemsFor(id)).filter((it) => it.kind !== 'addon');
  let extra = await addons.active(id);
  const reprice = b.price_fixed_at === 'confirmation';
  // Eingelöster Code (Modul vouchers): Rabatt auf die neuen Preise, Wertgutschein jetzt anrechnen
  const vs = b.voucher_id ? voucherSvc() : null;
  const voucher = vs ? await vs.findById(b.voucher_id) : null;
  // Preisart des Termins jetzt „Abrechnung außerhalb“ (z. B. Anfrage ohne Termin, Termin zugewiesen): ohne Beträge
  const external = reprice && (await pricingFor(b.occurrence_id)).mode === 'external';
  const [occ] = await occService.hydrate([await occRepo.findById(b.occurrence_id)]);
  if (reprice) {
    items = await repriceItems(b, participants, items.filter((it) => it.kind !== 'discount'));
    // Zusätze: der Preis je Einheit bleibt, Tage und Stunden nach dem (vielleicht neuen) Termin
    extra = addons.adjusted(extra, occService.priceContext(occ));
  }
  const names = extra.length ? await addonCtx.kind.personNames(id) : {};
  const discount = items.filter((it) => it.kind === 'discount');
  items = [...items.filter((it) => it.kind !== 'discount'), ...extra.map((r) => addons.line(r, names[r.participant_id])), ...discount];
  if (reprice) {
    if (voucher) items = vs.applyDiscount(items, voucher, i18n.pick(b.lang));
  }
  await addons.inLine(extra, () => withTransaction(async (conn) => {
    await addons.lock(conn, extra);
    await repo.lockOccurrence(conn, b.occurrence_id);
    const counts = (await repo.seatCounts([b.occurrence_id], conn))[b.occurrence_id];
    const held = ['pending', 'received'].includes(b.status) ? b.quantity : 0; // zählt schon
    const left = b.capacity ? b.capacity - (counts.taken - held) : Infinity;
    if (b.quantity > left && !allowOverbooking)
      throw new ValidationError({ action: `Nicht genug Plätze frei (${Math.max(0, left)} frei, ${b.quantity} benötigt). Zum Überbuchen „Überbuchung zulassen“ anhaken.` });
    if (!['pending', 'received'].includes(b.status) || b.hold_until) await addons.check(conn, { itemId: id, rows: extra, periods: addonCtx.periodsOf(occ), force: allowOverbooking }).catch(asAction('action', ' Trotzdem bestätigen: „Überbuchung zulassen“ anhaken.'));
    const total = totalOf(items);
    if (reprice) await repo.replaceItems(conn, id, items);
    if (reprice) for (const r of extra) await addons.update(conn, r.id, { units: r.units, total_cents: r.total_cents });
    const cover = voucher && voucher.kind === 'value' && !b.voucher_cents && total > 0 ? await vs.redeem(conn, voucher.id, b.order_id, total, user.id) : 0;
    const voucherCents = (b.voucher_cents || 0) + cover;
    const byVoucher = cover > 0 && total - voucherCents <= 0 && b.payment_status !== 'paid';
    await repo.update(conn, id, {
      status: 'confirmed', confirmed_at: new Date(), total_cents: total, hold_until: null, voucher_cents: voucherCents,
      payment_status: b.payment_status === 'paid' || byVoucher ? 'paid' : total > 0 ? 'open' : 'none',
      ...(byVoucher ? { paid_at: new Date(), payment_method: 'voucher', payment_provider: null } : {}),
      ...(external ? { payment_method: 'external', payment_provider: null } : {}),
    }, user.id);
  }));
  await events.emit('booking.confirmed', { id, from: b.status, notify, userId: user.id });
  await events.emit('order.confirmed', { id: b.order_id, itemId: id, notify, userId: user.id });
}

async function decline(id, user, { notify = true } = {}) {
  const b = await getOr404(id);
  if (!['received', 'requested', 'waitlisted'].includes(b.status)) throw new ValidationError({ action: 'Nur eingegangene Buchungen, Anfragen und Wartelisten-Einträge lassen sich ablehnen.' });
  await withTransaction((conn) => repo.update(conn, id, { status: 'declined', cancelled_at: new Date(), ...(b.payment_status === 'open' ? { payment_status: 'none' } : {}) }, user.id));
  await events.emit('booking.declined', { id, from: b.status, notify, userId: user.id });
}

/**
 * opts.body: Formular (Felder der Erweiterungen, z. B. Stornogebühr).
 * opts.by: 'admin' oder 'booker' (selbst storniert über den Link, ohne user; Prüfung der Frist in booking-manage)
 * opts.occurrenceCancelled: weil der Termin abgesagt ist (andere Mail, siehe occurrence-cancel)
 */
async function cancel(id, user, { notify = true, body = {}, by = 'admin', occurrenceCancelled = false } = {}) {
  const b = await getOr404(id);
  if (['declined', 'cancelled'].includes(b.status)) throw new ValidationError({ action: i18n.t(by === 'booker' ? b.lang : i18n.MAIN, 'manage.err.ended') });
  if (flow.isManaged(b)) return flow.cancel(b.order_id, id, { user, by, body, notify, occurrenceCancelled });
  const v = { status: 'cancelled', cancelled_at: new Date() };
  if (b.payment_status === 'open') v.payment_status = 'none';
  const userId = user ? user.id : null;
  await withTransaction(async (conn) => {
    await repo.lockBooking(conn, id);
    await repo.update(conn, id, v, userId);
    // Mit Wertgutschein bezahlter Teil zurück auf den Gutschein (abzüglich einer Stornogebühr, soweit sie ihn betrifft)
    const vs = b.voucher_id && b.voucher_cents > 0 ? voucherSvc() : null;
    if (vs) {
      const fee = by === 'booker' ? 0 : require('../pricing/pricing.service').parseAmount((body || {}).cancel_fee).value || 0;
      const back = b.voucher_cents - voucherFeeShare(b, fee);
      await vs.release(conn, b.voucher_id, b.order_id, back, { userId, note: 'Storno' });
    }
    await extensions.onCancel(conn, { ...b, ...v }, by === 'booker' ? {} : body || {}, user, { by });
  });
  // Schon bezahlt: online wird erstattet (Modul payments), per Überweisung erstattet das Team (ohne den Gutschein-Anteil)
  const paid = b.payment_status === 'paid' ? (dueOf(b) || 0) : 0;
  const refund = b.payment_method === 'online' ? { refundOnline: paid } : { refundManual: paid };
  await events.emit('booking.cancelled', { id, notify, userId, by, from: b.status, ...refund, occurrenceCancelled, refunded: (body || {}).refund === '1' });
  await events.emit('order.cancelled', { id: b.order_id, itemId: id, notify, userId });
}

async function setPayment(id, status, user) {
  const b = await getOr404(id);
  if (!['open', 'paid', 'refunded'].includes(status)) throw new ValidationError({ action: 'Unbekannter Zahlungsstatus.' });
  if (flow.isManaged(b)) return flow.setPayment(b.order_id, status, user);
  if (status === 'paid' && !(b.total_cents > 0)) throw new ValidationError({ action: 'Für diese Buchung ist nichts zu zahlen.' });
  await withTransaction((conn) => repo.update(conn, id, { payment_status: status, paid_at: status === 'paid' ? new Date() : null }, user.id));
}

/* ---------- Online-Zahlung (für das Modul payments) ---------- */

/** Lässt sich die Buchung jetzt online bezahlen? → Anbieter-Liste oder null */
async function onlinePayable(b) {
  if (!(dueOf(b) > 0) || b.payment_status === 'paid') return null;
  if (!['pending', 'expired', 'confirmed'].includes(b.status) || !b.occurrence_id) return null;
  const s = (await settings.resolve([b.occurrence_id]))[b.occurrence_id];
  // Über der Grenze nur, wenn Online-Zahlung schon gewählt ist
  const choices = overLimit(dueOf(b)) ? null : paymentChoices(s, { mode: 'prices' }, { forRequest: true });
  // Bereits gewählte Online-Zahlung bleibt möglich, auch wenn die Einstellung inzwischen anders ist
  if (!choices && b.payment_method === 'online' && paymentProviders().length) return paymentProviders();
  return choices ? choices.online : null;
}

/**
 * Vor einem (neuen) Zahlungsversuch: Plätze (wieder) halten. Verfallene Buchungen werden wieder
 * aufgenommen, wenn genug Plätze frei sind. Bestätigte Buchungen (z. B. nach einer Anfrage) bleiben, wie sie sind.
 */
async function holdForPayment(id, provider, { byInvoice = false } = {}) {
  const b = await getOr404(id);
  if (b.status === 'confirmed' && !byInvoice) {
    await withTransaction((conn) => repo.update(conn, id, { payment_method: 'online', payment_provider: provider }, null));
    return;
  }
  if (!['pending', 'expired'].includes(b.status)) throw new ValidationError({ payment: i18n.t(b.lang, 'booking.err.not_payable') });
  const extra = await addons.active(id);
  await addons.inLine(extra, () => withTransaction(async (conn) => {
    await addons.lock(conn, extra);
    await repo.lockOccurrence(conn, b.occurrence_id);
    const fresh = await repo.findById(id);
    if (!['pending', 'expired'].includes(fresh.status)) throw new ValidationError({ payment: i18n.t(b.lang, 'booking.err.not_payable') });
    const counts = (await repo.seatCounts([b.occurrence_id], conn))[b.occurrence_id];
    const holding = fresh.status === 'pending' && fresh.hold_until && new Date(fresh.hold_until) > new Date();
    const left = b.capacity ? b.capacity - (counts.taken - (holding ? fresh.quantity : 0)) : Infinity;
    if (fresh.quantity > left) throw new ValidationError({ payment: i18n.t(b.lang, 'booking.err.no_seats_pay') });
    if (!holding) await addons.check(conn, { itemId: id, rows: extra, periods: (await addonCtx.kind.periods([id], null, conn))[id], lang: b.lang }).catch(asAction('payment'));
    // Verfallen: der Wertgutschein wurde zurückgebucht, jetzt wieder anrechnen (soweit Guthaben da ist)
    const vs = fresh.voucher_id && !fresh.voucher_cents && fresh.total_cents > 0 ? voucherSvc() : null;
    const cover = vs ? await vs.redeem(conn, fresh.voucher_id, fresh.order_id, fresh.total_cents, null) : 0;
    const covered = fresh.total_cents - (cover || fresh.voucher_cents || 0) <= 0;
    await repo.update(conn, id, byInvoice ? {
      status: 'confirmed', confirmed_at: new Date(), hold_until: null, cancelled_at: null, payment_provider: null,
      payment_method: covered ? 'voucher' : 'invoice', payment_status: covered ? 'paid' : 'open', paid_at: covered ? new Date() : null,
      ...(cover ? { voucher_cents: cover } : {}),
    } : {
      status: 'pending', hold_until: holdUntil(), payment_method: 'online', payment_provider: provider, payment_status: 'open', cancelled_at: null,
      ...(cover ? { voucher_cents: cover } : {}),
    }, null);
  }));
}

/** Online-Zahlung gewählt, aber nicht geschafft: Darf auf Rechnung gewechselt werden? Nur wo beides eingestellt ist und vor dem Beginn */
async function invoiceable(b) {
  if (!['pending', 'expired'].includes(b.status) || !b.occurrence_id || !(dueOf(b) > 0)) return false;
  if ((await settings.resolve([b.occurrence_id]))[b.occurrence_id].payment_options !== 'both') return false;
  const o = await occRepo.findById(b.occurrence_id);
  return !!o && o.status !== 'cancelled' && (b.status === 'pending' || o.first_date > require('../../lib/time').todayIn(o.timezone));
}

/** Auf Rechnung wechseln: gleich fest gebucht, wenn (noch) Plätze frei sind */
async function toInvoice(id) {
  const b = await getOr404(id);
  if (!await invoiceable(b)) throw new ValidationError({ payment: i18n.t(b.lang, 'pay.err.no_invoice') });
  await holdForPayment(id, null, { byInvoice: true });
  await events.emit('booking.confirmed', { id, from: b.status, notify: true, userId: null, via: 'invoice' });
  await events.emit('order.confirmed', { id: b.order_id, itemId: id, notify: true, userId: null });
}

/**
 * Zahlung eingegangen (vom Modul payments, nach Prüfung beim Anbieter). Wartende oder verfallene
 * Buchungen werden bestätigt; das Geld ist da, also auch dann, wenn es inzwischen eng wird (Überbuchung).
 */
async function markPaid(id, { provider = null } = {}) {
  const b = await getOr404(id);
  const confirmNow = ['pending', 'expired'].includes(b.status);
  // Schon bezahlt (z. B. über eine andere Position desselben Auftrags): nur noch bestätigen, was wartet
  if (b.payment_status === 'paid' && !confirmNow) return;
  const v = { payment_status: 'paid', paid_at: new Date(), hold_until: null };
  if (provider) Object.assign(v, { payment_method: 'online', payment_provider: provider });
  if (confirmNow) Object.assign(v, { status: 'confirmed', confirmed_at: new Date() });
  await withTransaction((conn) => repo.update(conn, id, v, null));
  if (confirmNow) {
    await events.emit('booking.confirmed', { id, from: b.status, notify: true, userId: null, via: 'payment' });
    await events.emit('order.confirmed', { id: b.order_id, itemId: id, notify: true, userId: null });
  } else await events.emit('booking.paid', { id });
}

/** Aufgabe: Buchungen, deren Plätze nicht mehr gehalten sind, verfallen lassen */
async function expireHolds() {
  if (!modules.isEnabled('bookings')) return;
  for (const id of await repo.expiredHolds()) {
    const changed = await withTransaction(async (conn) => {
      const [r] = await conn.query(
        "UPDATE bookings SET status = 'expired', hold_until = NULL WHERE id = ? AND status = 'pending' AND hold_until < ?", [id, new Date()]);
      if (!r.affectedRows) return false;
      // Mit Wertgutschein bezahlter Teil zurück auf den Gutschein (wird bei einem neuen Zahlungsversuch wieder angerechnet)
      const [[b]] = await conn.query(`SELECT od.id AS order_id, od.voucher_id, od.voucher_cents FROM bookings b ${orders.join('b')} WHERE b.id = ?`, [id]);
      const vs = b && b.voucher_id && b.voucher_cents > 0 ? voucherSvc() : null;
      if (vs) {
        await vs.release(conn, b.voucher_id, b.order_id, b.voucher_cents, { note: 'Zahlung nicht abgeschlossen' });
        await conn.query('UPDATE orders SET voucher_cents = 0 WHERE id = ?', [b.order_id]);
      }
      return true;
    });
    if (changed) await events.emit('booking.expired', { id });
  }
}

async function saveNote(id, note, user) {
  await getOr404(id);
  const v = text(note);
  if (v && v.length > 5000) throw new ValidationError({ internal_note: 'Höchstens 5000 Zeichen.' });
  await withTransaction((conn) => repo.update(conn, id, { internal_note: v }, user.id));
}

/* ---------- API ---------- */

/** JSON der API in die Felder des Formulars übersetzen, damit dieselben Prüfungen gelten */
function bodyFromJson(j) {
  const s = (v) => (v == null ? '' : typeof v === 'object' ? '' : String(v));
  const bk = j && typeof j.booker === 'object' && j.booker ? j.booker : {};
  const body = {};
  for (const f of ['first_name', 'last_name', 'email', 'phone', 'company', 'street', 'postal_code', 'city', 'country', 'vat_id']) body[f] = s(bk[f]);
  body.salutation = s(bk.salutation);
  body.message = s(j && j.message);
  if (bk.participates) { body.self = '1'; body.self_price = s(bk.price); }
  const ps = Array.isArray(j && j.participants) ? j.participants.slice(0, MAX_PARTICIPANTS + 1) : [];
  ps.forEach((p, i) => {
    const x = p && typeof p === 'object' ? p : {};
    body[`p${i}_salutation`] = s(x.salutation);
    body[`p${i}_first`] = s(x.first_name); body[`p${i}_last`] = s(x.last_name); body[`p${i}_email`] = s(x.email); body[`p${i}_price`] = s(x.price);
  });
  // Nur Anzahl: quantity (ein Preis) oder tickets: [{ price, quantity }]
  if (j && j.quantity != null) body.quantity = s(j.quantity);
  if (j && Array.isArray(j.tickets)) j.tickets.forEach((t) => { if (t && typeof t === 'object') body[`qty_${s(t.price)}`] = s(t.quantity); });
  if (j && j.terms_accepted === true) body.terms = '1';
  if (j && j.privacy_accepted === true) body.privacy = '1';
  if (j && j.payment != null) body.payment = s(j.payment);
  if (j && j.voucher_code != null) body.voucher_code = s(j.voucher_code);
  if (j && j.website != null) body.bk_hp = s(j.website); // Falle für Bots wie im Formular
  return body;
}

/** Was GET …/bookings/options über das Formular hinaus zeigt: Angaben der Erweiterungen und Uploads */
function apiOptions(ctx, lang = i18n.MAIN) {
  return {
    ...extensions.apiOptions(ctx.sections, lang),
    // Zusätze (Produkte) oder null; Auswahl als addons: [{ product, quantity }], bei per „person“ mit Namen an der Person
    // Hinweise zu Adresse und Zahlung nur, wenn sie von der Auswahl abhängen (address_conditional)
    addons: ctx.addons ? { ...addons.api(ctx.addons, lang), address_note: ctx.extraPaid ? i18n.t(lang, 'addons.address_note') : null, payment_note: ctx.extraPaid ? i18n.t(lang, 'addons.payment_note') : null } : null,
    uploads: { max_bytes: config.maxUploadBytes, types: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] },
  };
}

/** (key) → { salutation, salutation_label } in einer Sprache (Bezeichnung null, wenn die Anrede fehlt oder das Modul aus ist) */
async function salutationLabels(lang) {
  const svc = require('../salutations/salutations.service');
  const map = svc.isEnabled() ? await svc.byKey(lang) : new Map();
  return (key) => ({ salutation: key || null, salutation_label: key && map.get(key) ? map.get(key).label : null });
}

/** { Schlüssel: Bezeichnung } aller Anreden in einer Sprache (leer, wenn das Modul aus ist) – für Ansichten */
async function salutationNames(lang = i18n.MAIN) {
  const svc = require('../salutations/salutations.service');
  if (!svc.isEnabled()) return {};
  return Object.fromEntries([...(await svc.byKey(lang)).values()].map((s) => [s.key, s.label]));
}

/**
 * Zahlung den Buchenden zeigen (Zahlungsart, offen/bezahlt, Hinweis zur Erstattung)? Nicht bei „Rechnung (Überweisung)“,
 * wenn das Modul invoices aus ist: dann rechnet der Veranstalter außerhalb ab und das System kennt den Stand nicht.
 */
const paymentVisible = (b) => b.payment_method !== 'external' && !(b.payment_method === 'invoice' && !modules.isEnabled('invoices'));

/** Buchung als JSON für die Seite der Buchenden (über den geheimen Link): mit Personen-IDs und Teilen der Erweiterungen */
async function toApiFull(b, lang = i18n.MAIN) {
  lang = i18n.pick(lang);
  if (lang !== i18n.MAIN) {
    // Titel der Veranstaltung in der Sprache der Antwort
    const t = (await require('../events/events.service').tr.forLang([b.event_id], lang))[b.event_id];
    if (t && t.title) b = { ...b, event_title: t.title };
  }
  const d = await details(b);
  const out = toApi(d, lang);
  // Teil eines Auftrags mit mehreren Positionen: dort steht die gemeinsame Zahlung
  out.order = await require('../orders/order.pages').ref(b, lang);
  const sal = await salutationLabels(lang);
  out.participants = d.participants.map((p) => ({ id: p.id, ...sal(p.salutation), first_name: p.first_name, last_name: p.last_name, email: p.email || null, is_booker: !!p.is_booker }));
  out.booker = { ...sal(b.salutation), first_name: b.first_name, last_name: b.last_name, email: b.email, phone: b.phone || null, company: b.company };
  out.taxes = d.taxes.map((t) => ({ rate: t.rate, gross: t.gross, tax: t.tax }));
  out.payment.status_text = i18n.t(lang, `booking.payment_status.${b.payment_status}`);
  out.payment.method_text = b.payment_method === 'online' && b.payment_provider ? paymentLabel(b) : i18n.t(lang, `booking.payment_method.${b.payment_method}`);
  out.payment.paid_at = b.paid_at || null;
  // Restguthaben des eingelösten Wertgutscheins (nur über den geheimen Link der Buchung)
  if (out.voucher && d.voucher && d.voucher.kind === 'value') Object.assign(out.voucher, { balance: d.voucher.balance_cents, valid_until: d.voucher.valid_until || null });
  Object.assign(out, await extensions.apiData(b, d.participants, lang));
  out.addons_open_note = addons.openNote(out.addons, lang);
  // Was die buchende Person selbst ändern darf (Buchung verwalten)
  const m = await require('./booking-manage').state(b, d.participants);
  out.manage = { until: m.until, can_edit: m.can_edit, can_cancel: m.can_cancel, can_cancel_persons: m.can_cancel_persons };
  return out;
}

function toApi(d, lang = i18n.MAIN) {
  const b = d.booking;
  return {
    id: b.id, number: b.number, kind: b.kind, lang: b.lang || i18n.MAIN, status: b.status, status_text: i18n.t(lang, `booking.status.${b.status}`), quantity: b.quantity,
    event: { id: b.event_id, slug: b.event_slug, title: b.event_title },
    // null bei einer Anfrage ohne Termin (bis die Redaktion einen zuweist)
    occurrence: b.occurrence_id ? { id: b.occurrence_id, event_title: b.event_title, first_date: b.first_date, last_date: b.last_date } : null,
    participants: d.participants.map((p) => ({ first_name: p.first_name, last_name: p.last_name })),
    // kind: participation (Teilnahme), addon (Zusatz) oder discount (Rabatt eines Rabattcodes, negativer Betrag)
    items: d.items.map((it) => ({ kind: it.kind, label: it.label, price_group: it.price_group_label, location: it.location_name, persons: it.persons, quantity: it.quantity, unit_amount: it.unit_amount_cents, total: it.total_cents, tax_rate: it.tax_rate })),
    currency: b.currency, total: b.total_cents, total_text: b.total_cents == null ? null : money(b.total_cents, lang),
    // Eingelöster Code: kind value (Wertgutschein, amount = damit bezahlt) oder discount (Rabattcode, amount = Rabatt)
    voucher: b.voucher_code ? {
      code: b.voucher_code, kind: d.voucher ? d.voucher.kind : null,
      amount: d.voucher && d.voucher.kind === 'discount' ? -d.items.filter((it) => it.kind === 'discount').reduce((s, it) => s + (it.total_cents || 0), 0) : b.voucher_cents || 0,
    } : null,
    payment: {
      method: b.payment_method, provider: b.payment_provider, status: b.payment_status, hold_until: b.hold_until,
      // false: Zahlung nicht anzeigen (Rechnung außerhalb des Systems, Modul invoices aus)
      visible: paymentVisible(b),
      // false: keine Beträge zeigen (Preisart „Abrechnung außerhalb“), auch keine Positionen und Summe
      amounts_visible: amountsVisible(b),
      // Noch zu zahlen (Summe minus Wertgutschein); null, solange der Preis offen ist
      amount_due: d.due, amount_due_text: d.due == null ? null : money(d.due, lang),
    },
    created_at: b.created_at,
  };
}

module.exports = {
  STATUSES, PAYMENT_STATUSES, PAYMENT_METHODS, money, extensions, pageUrl, dueOf, voucherFeeShare,
  formContext, emptyForm, qtyField, echo, create, getOr404, details, confirm, decline, cancel, setPayment, saveNote,
  eventRequestContext, createEventRequest, checkEventRequest, assignOccurrence, assignableOccurrences,
  prepare, place, legalUrls, invoiceable, toInvoice, bodyFromJson, toApi, toApiFull, apiOptions, taxBreakdown, salutationNames,
  paymentLabel, onlinePayable, receivedHints, hintHtml, paymentVisible, amountsVisible, holdForPayment, markPaid, expireHolds,
};
