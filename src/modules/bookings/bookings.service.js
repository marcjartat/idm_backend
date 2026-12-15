const crypto = require('crypto');
const config = require('../../config');
const { withTransaction } = require('../../db/pool');
const modules = require('../../lib/modules');
const repo = require('./bookings.repository');
const settings = require('./bookings.settings');
const extensions = require('./booking-extensions');
const occRepo = require('../events/occurrences.repository');
const occService = require('../events/occurrences.service');
const { text, lengthErrors } = require('../../lib/input');
const countries = require('../../lib/countries');
const { HttpError, ValidationError } = require('../../lib/errors');
const events = require('../../lib/events');
const i18n = require('../../lib/i18n');

const STATUSES = {
  requested: 'Angefragt',
  waitlisted: 'Warteliste',
  pending: 'Wartet auf Zahlung',
  confirmed: 'Bestätigt',
  declined: 'Abgelehnt',
  cancelled: 'Storniert',
  expired: 'Verfallen (nicht bezahlt)',
};
const PAYMENT_STATUSES = { none: 'nichts zu zahlen', open: 'offen', paid: 'bezahlt', refunded: 'erstattet' };
const PAYMENT_METHODS = { invoice: 'Rechnung (Überweisung)', online: 'Online-Zahlung' };

/*
 * Online-Zahlung: das Modul payments meldet sich hier an (setPaymentHook), das Buchungsmodul kennt es sonst nicht.
 * hook: { isEnabled(), providers() → [{ key, label, hint }] (eingerichtete Anbieter), holdMinutes, labelOf(key) }
 */
let paymentHook = null;
const setPaymentHook = (h) => { paymentHook = h; };
const paymentProviders = () => (paymentHook && paymentHook.isEnabled() ? paymentHook.providers() : []);
/** Anzeige der Zahlungsart einer Buchung, z. B. „Stripe“ oder „Rechnung (Überweisung)“ */
const paymentLabel = (b) => (b.payment_method === 'online' && b.payment_provider
  ? (paymentHook && paymentHook.labelOf ? paymentHook.labelOf(b.payment_provider) : b.payment_provider)
  : PAYMENT_METHODS[b.payment_method] || b.payment_method);
const holdUntil = () => new Date(Date.now() + ((paymentHook && paymentHook.holdMinutes) || 30) * 60000);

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
  return { online, invoice: opt === 'both' };
}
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

/** Betrag als Text; lang: Sprache (Standard Deutsch) */
const money = (cents, lang = i18n.MAIN) => i18n.money(cents, config.currency, lang);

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
  const quantity = s.participant_mode === 'quantity';
  const open = admin ? o.status !== 'cancelled'
    : isRequest ? !['cancelled', 'past', 'unpublished', 'closed', 'not_yet_open'].includes(availability.state) : availability.can_book;
  const pricing = await pricingFor(o.id, { publicOnly: !admin, lang });
  const salutations = await salutationOptions(lang);
  const legal = await legalUrls(lang);
  return {
    occurrence: o, setting: s, lang, isRequest, quantity, availability, open, admin,
    salutations, required: requiredFor(s, salutations, admin), maxPerBooking: settings.maxPerBooking(s),
    privacyUrl: admin ? null : legal.privacy,
    intro: admin ? null : await introText('booking_intro', lang, { deadline: availability.closes_at ? require('../../lib/time').formatInZone(availability.closes_at, o.timezone, lang) : null }),
    counts,
    pricing,
    payment: admin || availability.state === 'waitlist' ? null : paymentChoices(s, pricing),
    holdMinutes: (paymentHook && paymentHook.holdMinutes) || 30,
    // Nur Anzahl: keine Personen, also keine Abfragen je Person; Fragen je Buchung schon
    sections: await extensions.formSections(o, { persons: !quantity }),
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
  return { ...body, participantRows: rows };
}

function emptyForm(ctx) {
  return { country: ctx.defaultCountry, self: '1', participantRows: [] };
}

/**
 * Formular lesen und prüfen. → { booker, participants, choices, errors }
 * participants: [{ index, first_name, last_name, email, is_booker, price }] (price = Schlüssel der Preisauswahl)
 */
function readBooking(body, ctx) {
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
  // Rechnungsadresse nur nötig, wenn etwas zu zahlen ist
  if (ctx.pricing.mode === 'prices') {
    if (!b.street) errors.street = T('booking.err.street');
    if (!b.postal_code) errors.postal_code = T('booking.err.postal_code');
    if (!b.city) errors.city = T('booking.err.city');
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

  const payWith = readPayment(body, ctx, errors);
  if (ctx.quantity) {
    const tickets = readTickets(body, ctx, errors);
    if (ctx.termsUrl && body.terms !== '1') errors.terms = T('booking.err.terms');
    if (ctx.privacyUrl && body.privacy !== '1') errors.privacy = T('booking.err.privacy');
    return { booker: b, participants: [], tickets, quantity: tickets.reduce((s, t) => s + t.count, 0), payWith, errors };
  }

  const participants = [];
  if (body.self === '1') {
    participants.push({ index: 'self', salutation: b.salutation, first_name: b.first_name, last_name: b.last_name, email: b.email, is_booker: true, price: pickPrice(text(body.self_price), 'self_price') });
  }
  for (const i of participantIndexes(body)) {
    const p = { index: i, first_name: text(body[`p${i}_first`]), last_name: text(body[`p${i}_last`]), email: text(body[`p${i}_email`]), is_booker: false };
    if (!p.first_name && !p.last_name && !p.email) continue; // leere Zeile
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
  return { booker: b, participants, tickets: null, quantity: participants.length, payWith, errors };
}

/** Gewählte Zahlungsart: Schlüssel des Anbieters oder null (auf Rechnung) */
function readPayment(body, ctx, errors) {
  const p = ctx.payment;
  if (!p) return null;
  const raw = text(body.payment);
  if (raw === 'invoice' && p.invoice) return null;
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
    const name = `${p.first_name} ${p.last_name}`;
    const base = { id: crypto.randomUUID(), kind: 'participation', participant_id: participantIds[i], quantity: 1, persons: 1 };
    if (!opt) {
      // kostenlos oder Preis offen (auf Anfrage, kein Preismodul)
      const free = pricing.mode === 'free';
      items.push({ ...base, label: T('booking.item.participation', { name }), unit_amount_cents: free ? 0 : null, total_cents: free ? 0 : null });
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
      label: x.unit === 'flat' ? T('booking.item.flat', { group: x.group.label }) : T('booking.item.participation', { name }),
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
function taxBreakdown(items) {
  const by = new Map();
  for (const it of items) {
    if (it.total_cents == null || it.tax_rate == null || !it.total_cents) continue;
    by.set(it.tax_rate, (by.get(it.tax_rate) || 0) + it.total_cents);
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([rate, gross]) => ({ rate, gross, tax: gross - Math.round(gross / (1 + rate / 100)) }));
}

/* ---------- Anlegen ---------- */

const newToken = () => crypto.randomBytes(32).toString('base64url');

/** Adresse der Seite einer Buchung für die Buchenden: eigenes Frontend (BOOKING_PAGE_URL) oder diese App */
const pageUrl = (token) => (config.booking.pageUrl
  ? config.booking.pageUrl.replace('{token}', encodeURIComponent(token))
  : `${config.publicUrl}/buchung/${token}`);

/**
 * Buchung oder Anfrage anlegen. → { id, token, status }
 * opts: { source: 'public' | 'api' | 'admin', files: Uploads (multer) }
 * API: json = die Buchung als JSON (body kommt aus bodyFromJson); Erweiterungen übersetzen ihre Teile daraus
 * Verwaltung (source admin): user, allowOverbooking, notify (Bestätigung an die Person), note (interne Notiz)
 */
async function create(occurrenceId, body, { source = 'public', files = [], json = null, lang = null, user = null, allowOverbooking = false, notify = true, note = null } = {}) {
  const admin = source === 'admin';
  const ctx = await formContext(occurrenceId, { admin, lang });
  const T = (key, vars) => i18n.t(ctx.lang, key, vars);
  files = [...files];
  if (json) extensions.fromJson(json, body, files, ctx.sections);
  if (!ctx.open && admin) throw new ValidationError({ booking: 'Der Termin ist abgesagt.' });
  if (!ctx.open) {
    const msg = T(ctx.availability.state === 'full' ? 'booking.err.full' : ctx.isRequest ? 'booking.err.request_closed' : 'booking.err.not_bookable');
    throw new ValidationError({ booking: msg });
  }
  if (text(body.bk_hp)) throw new ValidationError({ booking: T('booking.err.rejected') }); // Falle für Bots
  const r = readBooking(body, ctx);
  const ext = await extensions.read(body, { occurrence: ctx.occurrence, participants: r.participants, files, lang: ctx.lang, admin: !!ctx.admin }, ctx.sections);
  const errors = extensions.mergeErrors({ ...r.errors }, ext.errors);
  if (Object.keys(errors).length) throw new ValidationError(errors);

  const o = ctx.occurrence;
  const id = crypto.randomUUID();
  const token = newToken();
  const participantIds = r.participants.map(() => crypto.randomUUID());
  const items = r.tickets ? buildTicketItems(r.tickets, ctx.pricing, ctx.lang) : buildItems(r.participants, participantIds, ctx.pricing, ctx.lang);
  const need = r.quantity;
  const total = totalOf(items);

  const result = await withTransaction(async (conn) => {
    await repo.lockOccurrence(conn, o.id);
    const counts = (await repo.seatCounts([o.id], conn))[o.id];
    let status;
    if (ctx.isRequest) status = 'requested';
    else {
      const left = o.capacity ? o.capacity - counts.taken : Infinity;
      if (need <= left || (admin && allowOverbooking)) status = 'confirmed';
      else if (admin) throw new ValidationError({ booking: `Nicht genug Plätze frei (${Math.max(0, left)} frei, ${need} benötigt). Zum Überbuchen „Überbuchung zulassen“ anhaken.` });
      else if (o.waitlist_enabled && left <= 0) status = 'waitlisted';
      else if (left > 0) throw new ValidationError({ participants: left === 1 ? T('booking.err.seats_left_one') : T('booking.err.seats_left', { n: left }) });
      else throw new ValidationError({ booking: T('booking.err.full') });
    }
    // Online bezahlen: Plätze halten, bestätigt wird mit der Zahlung
    const online = status === 'confirmed' && r.payWith && total > 0;
    if (online) status = 'pending';
    const year = new Date().getFullYear();
    const n = await repo.nextNumber(conn, 'booking', String(year));
    const booking = {
      ...r.booker, quantity: need, number: `${config.booking.numberPrefix}-${year}-${String(n).padStart(5, '0')}`, access_token: token,
      occurrence_id: o.id, event_id: o.event_id, kind: ctx.isRequest ? 'request' : 'booking', status,
      price_fixed_at: ctx.isRequest ? ctx.setting.price_fixed_at : 'booking',
      currency: config.currency, total_cents: total,
      payment_method: online ? 'online' : 'invoice', payment_provider: online ? r.payWith : null,
      hold_until: online ? holdUntil() : null,
      payment_status: (status === 'confirmed' || online) && total > 0 ? 'open' : 'none',
      terms_accepted_at: ctx.termsUrl ? new Date() : null, privacy_accepted_at: ctx.privacyUrl ? new Date() : null, source, lang: ctx.lang,
      confirmed_at: status === 'confirmed' ? new Date() : null,
    };
    await repo.insert(conn, id, booking);
    await repo.insertParticipants(conn, id, r.participants.map((p, i) => ({ ...p, id: participantIds[i] })));
    await repo.replaceItems(conn, id, items);
    await extensions.save(conn, { id, ...booking, occurrence: o }, participantIds, ext.values);
    if (admin) await repo.update(conn, id, { internal_note: note ? note.slice(0, 5000) : null }, user ? user.id : null);
    return { id, token, status, number: booking.number, provider: booking.payment_provider };
  });
  await events.emit('booking.created', { id: result.id, status: result.status, source, notify, userId: user ? user.id : null });
  return result;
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

/** Anfrage ohne Termin anlegen → { id, token, status, number } */
async function createEventRequest(slugOrId, body, { source = 'public', lang = null } = {}) {
  const ctx = await eventRequestContext(slugOrId, { lang });
  const T = (key, vars) => i18n.t(ctx.lang, key, vars);
  if (text(body.bk_hp)) throw new ValidationError({ booking: T('booking.err.rejected') }); // Falle für Bots
  const r = readBooking(body, ctx);
  // Mindestanzahl Personen (Einstellung der Veranstaltung)
  if (!r.errors.quantity && r.quantity < ctx.minQuantity) r.errors.quantity = T('erq.err.min', { min: ctx.minQuantity });
  if (Object.keys(r.errors).length) throw new ValidationError(r.errors);
  const id = crypto.randomUUID();
  const token = newToken();
  const items = buildTicketItems(r.tickets, ctx.pricing, ctx.lang);
  const result = await withTransaction(async (conn) => {
    const year = new Date().getFullYear();
    const n = await repo.nextNumber(conn, 'booking', String(year));
    const booking = {
      ...r.booker, quantity: r.quantity, number: `${config.booking.numberPrefix}-${year}-${String(n).padStart(5, '0')}`, access_token: token,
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
  return { booking: b, participants, cancelledParticipants, items, taxes: taxBreakdown(items), total: b.total_cents };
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

/** opts: { allowOverbooking, notify: Person benachrichtigen (Vorgabe ja) } */
async function confirm(id, { allowOverbooking = false, notify = true } = {}, user) {
  const b = await getOr404(id);
  if (!['requested', 'waitlisted', 'pending', 'expired'].includes(b.status)) throw new ValidationError({ action: 'Nur Anfragen, Wartelisten- und offene Buchungen lassen sich bestätigen.' });
  if (!b.occurrence_id) throw new ValidationError({ action: 'Bitte zuerst einen Termin zuweisen.' });
  const participants = await repo.participantsFor(id);
  let items = await repo.itemsFor(id);
  if (b.price_fixed_at === 'confirmation') items = await repriceItems(b, participants, items);
  await withTransaction(async (conn) => {
    await repo.lockOccurrence(conn, b.occurrence_id);
    const counts = (await repo.seatCounts([b.occurrence_id], conn))[b.occurrence_id];
    const held = b.status === 'pending' ? b.quantity : 0; // zählt schon
    const left = b.capacity ? b.capacity - (counts.taken - held) : Infinity;
    if (b.quantity > left && !allowOverbooking)
      throw new ValidationError({ action: `Nicht genug Plätze frei (${Math.max(0, left)} frei, ${b.quantity} benötigt). Zum Überbuchen „Überbuchung zulassen“ anhaken.` });
    const total = totalOf(items);
    if (b.price_fixed_at === 'confirmation') await repo.replaceItems(conn, id, items);
    await repo.update(conn, id, {
      status: 'confirmed', confirmed_at: new Date(), total_cents: total, hold_until: null,
      payment_status: b.payment_status === 'paid' ? 'paid' : total > 0 ? 'open' : 'none',
    }, user.id);
  });
  await events.emit('booking.confirmed', { id, from: b.status, notify, userId: user.id });
}

async function decline(id, user, { notify = true } = {}) {
  const b = await getOr404(id);
  if (!['requested', 'waitlisted'].includes(b.status)) throw new ValidationError({ action: 'Nur Anfragen und Wartelisten-Einträge lassen sich ablehnen.' });
  await withTransaction((conn) => repo.update(conn, id, { status: 'declined', cancelled_at: new Date() }, user.id));
  await events.emit('booking.declined', { id, notify, userId: user.id });
}

/**
 * opts.body: Formular (Felder der Erweiterungen, z. B. Stornogebühr).
 * opts.by: 'admin' oder 'booker' (selbst storniert über den Link, ohne user; Prüfung der Frist in booking-manage)
 */
async function cancel(id, user, { notify = true, body = {}, by = 'admin' } = {}) {
  const b = await getOr404(id);
  if (['declined', 'cancelled'].includes(b.status)) throw new ValidationError({ action: i18n.t(by === 'booker' ? b.lang : i18n.MAIN, 'manage.err.ended') });
  const v = { status: 'cancelled', cancelled_at: new Date() };
  if (b.payment_status === 'open') v.payment_status = 'none';
  const userId = user ? user.id : null;
  await withTransaction(async (conn) => {
    await repo.lockBooking(conn, id);
    await repo.update(conn, id, v, userId);
    await extensions.onCancel(conn, { ...b, ...v }, by === 'booker' ? {} : body || {}, user, { by });
  });
  // Schon bezahlt: online wird erstattet (Modul payments), per Überweisung erstattet das Team
  const paid = b.payment_status === 'paid' ? (b.total_cents || 0) : 0;
  const refund = b.payment_method === 'online' ? { refundOnline: paid } : { refundManual: paid };
  await events.emit('booking.cancelled', { id, notify, userId, by, from: b.status, ...refund });
}

async function setPayment(id, status, user) {
  const b = await getOr404(id);
  if (!['open', 'paid', 'refunded'].includes(status)) throw new ValidationError({ action: 'Unbekannter Zahlungsstatus.' });
  if (status === 'paid' && !(b.total_cents > 0)) throw new ValidationError({ action: 'Für diese Buchung ist nichts zu zahlen.' });
  await withTransaction((conn) => repo.update(conn, id, { payment_status: status, paid_at: status === 'paid' ? new Date() : null }, user.id));
}

/* ---------- Online-Zahlung (für das Modul payments) ---------- */

/** Lässt sich die Buchung jetzt online bezahlen? → Anbieter-Liste oder null */
async function onlinePayable(b) {
  if (!(b.total_cents > 0) || b.payment_status === 'paid') return null;
  if (!['pending', 'expired', 'confirmed'].includes(b.status) || !b.occurrence_id) return null;
  const s = (await settings.resolve([b.occurrence_id]))[b.occurrence_id];
  const choices = paymentChoices(s, { mode: 'prices' }, { forRequest: true });
  // Bereits gewählte Online-Zahlung bleibt möglich, auch wenn die Einstellung inzwischen anders ist
  if (!choices && b.payment_method === 'online' && paymentProviders().length) return paymentProviders();
  return choices ? choices.online : null;
}

/**
 * Vor einem (neuen) Zahlungsversuch: Plätze (wieder) halten. Verfallene Buchungen werden wieder
 * aufgenommen, wenn genug Plätze frei sind. Bestätigte Buchungen (z. B. nach einer Anfrage) bleiben, wie sie sind.
 */
async function holdForPayment(id, provider) {
  const b = await getOr404(id);
  if (b.status === 'confirmed') {
    await withTransaction((conn) => repo.update(conn, id, { payment_method: 'online', payment_provider: provider }, null));
    return;
  }
  if (!['pending', 'expired'].includes(b.status)) throw new ValidationError({ payment: i18n.t(b.lang, 'booking.err.not_payable') });
  await withTransaction(async (conn) => {
    await repo.lockOccurrence(conn, b.occurrence_id);
    const fresh = await repo.findById(id);
    const counts = (await repo.seatCounts([b.occurrence_id], conn))[b.occurrence_id];
    const holding = fresh.status === 'pending' && fresh.hold_until && new Date(fresh.hold_until) > new Date();
    const left = b.capacity ? b.capacity - (counts.taken - (holding ? fresh.quantity : 0)) : Infinity;
    if (fresh.quantity > left) throw new ValidationError({ payment: i18n.t(b.lang, 'booking.err.no_seats_pay') });
    await repo.update(conn, id, {
      status: 'pending', hold_until: holdUntil(), payment_method: 'online', payment_provider: provider, payment_status: 'open', cancelled_at: null,
    }, null);
  });
}

/**
 * Zahlung eingegangen (vom Modul payments, nach Prüfung beim Anbieter). Wartende oder verfallene
 * Buchungen werden bestätigt; das Geld ist da, also auch dann, wenn es inzwischen eng wird (Überbuchung).
 */
async function markPaid(id, { provider = null } = {}) {
  const b = await getOr404(id);
  if (b.payment_status === 'paid') return;
  const v = { payment_status: 'paid', paid_at: new Date(), hold_until: null };
  if (provider) Object.assign(v, { payment_method: 'online', payment_provider: provider });
  const confirmNow = ['pending', 'expired'].includes(b.status);
  if (confirmNow) Object.assign(v, { status: 'confirmed', confirmed_at: new Date() });
  await withTransaction((conn) => repo.update(conn, id, v, null));
  if (confirmNow) await events.emit('booking.confirmed', { id, from: b.status, notify: true, userId: null, via: 'payment' });
  else await events.emit('booking.paid', { id });
}

/** Aufgabe: Buchungen, deren Plätze nicht mehr gehalten sind, verfallen lassen */
async function expireHolds() {
  if (!modules.isEnabled('bookings')) return;
  for (const id of await repo.expiredHolds()) {
    const changed = await withTransaction(async (conn) => {
      const [r] = await conn.query(
        "UPDATE bookings SET status = 'expired', hold_until = NULL WHERE id = ? AND status = 'pending' AND hold_until < ?", [id, new Date()]);
      return r.affectedRows > 0;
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
  if (j && j.website != null) body.bk_hp = s(j.website); // Falle für Bots wie im Formular
  return body;
}

/** Was GET …/bookings/options über das Formular hinaus zeigt: Angaben der Erweiterungen und Uploads */
function apiOptions(ctx, lang = i18n.MAIN) {
  return {
    ...extensions.apiOptions(ctx.sections, lang),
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
  const sal = await salutationLabels(lang);
  out.participants = d.participants.map((p) => ({ id: p.id, ...sal(p.salutation), first_name: p.first_name, last_name: p.last_name, email: p.email || null, is_booker: !!p.is_booker }));
  out.booker = { ...sal(b.salutation), first_name: b.first_name, last_name: b.last_name, email: b.email, phone: b.phone || null, company: b.company };
  out.taxes = d.taxes.map((t) => ({ rate: t.rate, gross: t.gross, tax: t.tax }));
  out.payment.status_text = i18n.t(lang, `booking.payment_status.${b.payment_status}`);
  out.payment.method_text = b.payment_method === 'online' && b.payment_provider ? paymentLabel(b) : i18n.t(lang, `booking.payment_method.${b.payment_method}`);
  out.payment.paid_at = b.paid_at || null;
  Object.assign(out, await extensions.apiData(b, d.participants, lang));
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
    items: d.items.map((it) => ({ label: it.label, price_group: it.price_group_label, location: it.location_name, persons: it.persons, quantity: it.quantity, unit_amount: it.unit_amount_cents, total: it.total_cents, tax_rate: it.tax_rate })),
    currency: b.currency, total: b.total_cents, total_text: b.total_cents == null ? null : money(b.total_cents),
    payment: { method: b.payment_method, provider: b.payment_provider, status: b.payment_status, hold_until: b.hold_until },
    created_at: b.created_at,
  };
}

module.exports = {
  STATUSES, PAYMENT_STATUSES, PAYMENT_METHODS, money, extensions, pageUrl,
  formContext, emptyForm, qtyField, echo, create, getOr404, details, confirm, decline, cancel, setPayment, saveNote,
  eventRequestContext, createEventRequest, assignOccurrence, assignableOccurrences,
  bodyFromJson, toApi, toApiFull, apiOptions, taxBreakdown, salutationNames,
  setPaymentHook, paymentLabel, onlinePayable, holdForPayment, markPaid, expireHolds,
};
