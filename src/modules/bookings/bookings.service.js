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

const STATUSES = {
  requested: 'Angefragt',
  waitlisted: 'Warteliste',
  pending: 'Wartet auf Zahlung',
  confirmed: 'Bestätigt',
  declined: 'Abgelehnt',
  cancelled: 'Storniert',
};
const PAYMENT_STATUSES = { none: 'nichts zu zahlen', open: 'offen', paid: 'bezahlt', refunded: 'erstattet' };
const PAYMENT_METHODS = { invoice: 'Rechnung (Überweisung)' };
const MAX_PARTICIPANTS = 50;
// Dieselbe Prüfung wie beim Versand: eine einzelne Adresse, ohne Umlaute in der Domain
const { isAddress } = require('../../lib/mailer');
const EMAIL_RE = { test: isAddress };

const money = (cents) => new Intl.NumberFormat('de-AT', { style: 'currency', currency: config.currency }).format((cents || 0) / 100);

/* ---------- Termin und Preise ---------- */

/** Preise eines Termins für die Buchung (alle öffentlichen Einzelpreise, nicht zusammengefasst) */
async function pricingFor(occurrenceId) {
  if (!modules.isEnabled('pricing')) return { mode: null, options: [] };
  const pricing = modules.all().find((m) => m.name === 'pricing');
  const ext = pricing && pricing.extensionsFor('event');
  if (!ext) return { mode: null, options: [] };
  const p = (await ext.childPricing([occurrenceId], { publicOnly: true, summarize: false }))[occurrenceId];
  if (!p) return { mode: null, options: [] };
  const options = p.mode === 'prices' ? p.prices.map((x) => ({
    key: `${x.group.key}|${x.location ? x.location.id : ''}`,
    label: `${x.group.label}${x.location ? ' · ' + x.location.name : ''}: ${x.is_from ? 'ab ' : ''}${x.amount_text} ${x.unit_label}`,
    price: x,
  })) : [];
  return { mode: p.mode, options };
}

/**
 * Alles, was das Buchungsformular eines Termins braucht. Wirft 404, wenn der Termin nicht
 * öffentlich ist oder nicht in dieser App gebucht wird.
 */
async function formContext(occurrenceId) {
  const o = await occRepo.findById(occurrenceId);
  if (!o || !['published', 'cancelled'].includes(o.status) || o.event_status !== 'published') throw new HttpError(404, 'Termin nicht gefunden');
  await occService.hydrate([o]);
  const s = (await settings.resolve([o.id]))[o.id];
  if (!['direct', 'request'].includes(s.mode)) throw new HttpError(404, 'Dieser Termin wird hier nicht gebucht.');
  const counts = (await repo.seatCounts([o.id]))[o.id];
  const availability = settings.availability(o, counts);
  const isRequest = s.mode === 'request';
  const quantity = s.participant_mode === 'quantity';
  const open = isRequest ? !['cancelled', 'past', 'unpublished', 'closed', 'not_yet_open'].includes(availability.state) : availability.can_book;
  return {
    occurrence: o, setting: s, isRequest, quantity, availability, open,
    pricing: await pricingFor(o.id),
    // Nur Anzahl: keine Personen, also auch keine Abfragen je Person
    sections: quantity ? [] : await extensions.formSections(o),
    countries: countries.options(config.booking.topCountries),
    termsUrl: config.booking.termsUrl,
    currency: config.currency,
    defaultCountry: config.booking.defaultCountry,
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
    index: i, first: body[`p${i}_first`] || '', last: body[`p${i}_last`] || '', email: body[`p${i}_email`] || '', price: body[`p${i}_price`] || '',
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
  const b = {};
  for (const f of ['first_name', 'last_name', 'email', 'phone', 'company', 'street', 'postal_code', 'city', 'country', 'vat_id', 'message'])
    b[f] = text(body[f]);
  if (!b.first_name) errors.first_name = 'Bitte den Vornamen angeben.';
  if (!b.last_name) errors.last_name = 'Bitte den Nachnamen angeben.';
  if (!b.email) errors.email = 'Bitte eine E-Mail-Adresse angeben.';
  else if (!EMAIL_RE.test(b.email)) errors.email = 'Bitte eine gültige E-Mail-Adresse angeben.';
  if (b.country) {
    b.country = b.country.toUpperCase();
    if (!countries.isCountry(b.country)) errors.country = 'Bitte ein Land aus der Liste wählen.';
  }
  // Rechnungsadresse nur nötig, wenn etwas zu zahlen ist
  if (ctx.pricing.mode === 'prices') {
    if (!b.street) errors.street = 'Bitte die Straße für die Rechnung angeben.';
    if (!b.postal_code) errors.postal_code = 'Bitte die PLZ angeben.';
    if (!b.city) errors.city = 'Bitte den Ort angeben.';
  }
  Object.assign(errors, lengthErrors(b, {
    first_name: 100, last_name: 100, email: 320, phone: 50, company: 200, street: 200, postal_code: 20, city: 100, vat_id: 30, message: 5000,
  }));

  const options = ctx.pricing.options;
  const pickPrice = (raw, key) => {
    if (!options.length) return null;
    if (options.length === 1) return options[0].key;
    if (!raw) { errors[key] = 'Bitte einen Preis wählen.'; return null; }
    if (!options.some((o) => o.key === raw)) { errors[key] = 'Dieser Preis ist nicht (mehr) wählbar.'; return null; }
    return raw;
  };

  if (ctx.quantity) {
    const tickets = readTickets(body, ctx, errors);
    if (ctx.termsUrl && body.terms !== '1') errors.terms = 'Bitte den Teilnahmebedingungen zustimmen.';
    return { booker: b, participants: [], tickets, quantity: tickets.reduce((s, t) => s + t.count, 0), errors };
  }

  const participants = [];
  if (body.self === '1') {
    participants.push({ index: 'self', first_name: b.first_name, last_name: b.last_name, email: b.email, is_booker: true, price: pickPrice(text(body.self_price), 'self_price') });
  }
  for (const i of participantIndexes(body)) {
    const p = { index: i, first_name: text(body[`p${i}_first`]), last_name: text(body[`p${i}_last`]), email: text(body[`p${i}_email`]), is_booker: false };
    if (!p.first_name && !p.last_name && !p.email) continue; // leere Zeile
    const key = `p${i}`;
    if (!p.first_name || !p.last_name) errors[key] = 'Bitte Vor- und Nachnamen angeben.';
    else if (p.email && !EMAIL_RE.test(p.email)) errors[key] = 'Bitte eine gültige E-Mail-Adresse angeben.';
    else if (Object.keys(lengthErrors(p, { first_name: 100, last_name: 100, email: 320 })).length) errors[key] = 'Name oder E-Mail ist zu lang.';
    p.price = pickPrice(text(body[`p${i}_price`]), key);
    participants.push(p);
  }
  if (!participants.length) errors.participants = 'Bitte mindestens eine teilnehmende Person angeben.';
  if (participants.length > MAX_PARTICIPANTS) errors.participants = `Höchstens ${MAX_PARTICIPANTS} Personen je Buchung.`;
  if (ctx.termsUrl && body.terms !== '1') errors.terms = 'Bitte den Teilnahmebedingungen zustimmen.';
  return { booker: b, participants, tickets: null, quantity: participants.length, errors };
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
    if (!Number.isInteger(n) || n < 0) { errors.quantity = 'Bitte die Anzahl als ganze Zahl angeben.'; continue; }
    if (n) tickets.push({ price: key, count: n });
  }
  const sum = tickets.reduce((s, t) => s + t.count, 0);
  if (!errors.quantity && !sum) errors.quantity = 'Bitte die gewünschte Anzahl angeben.';
  if (sum > MAX_PARTICIPANTS) errors.quantity = `Höchstens ${MAX_PARTICIPANTS} je Buchung.`;
  return tickets;
}

/* ---------- Preise einfrieren ---------- */

/**
 * Positionen aus den gewählten Preisen. Pauschale Preise zählen einmal je Buchung.
 * participantIds: IDs in der Reihenfolge von participants
 */
function buildItems(participants, participantIds, pricing) {
  const items = [];
  const flatDone = new Set();
  participants.forEach((p, i) => {
    const opt = pricing.options.find((o) => o.key === p.price);
    const name = `${p.first_name} ${p.last_name}`;
    const base = { id: crypto.randomUUID(), kind: 'participation', participant_id: participantIds[i], quantity: 1, persons: 1 };
    if (!opt) {
      // kostenlos oder Preis offen (auf Anfrage, kein Preismodul)
      const free = pricing.mode === 'free';
      items.push({ ...base, label: `Teilnahme ${name}`, unit_amount_cents: free ? 0 : null, total_cents: free ? 0 : null });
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
      label: x.unit === 'flat' ? `Pauschale ${x.group.label}` : `Teilnahme ${name}`,
      price_option: opt.key, price_group_key: x.group.key, price_group_label: x.group.label,
      location_id: x.location ? x.location.id : null, location_name: x.location ? x.location.name : null,
      unit: x.unit, quantity: x.quantity, unit_amount_cents: x.amount, total_cents: x.total, tax_rate: x.tax_rate,
    });
  });
  return items;
}

/** Positionen bei „nur Anzahl“: eine je gewähltem Preis, pauschale Preise einmal */
function buildTicketItems(tickets, pricing) {
  return tickets.map((t) => {
    const opt = pricing.options.find((o) => o.key === t.price);
    const base = { id: crypto.randomUUID(), kind: 'participation', participant_id: null, quantity: 1, persons: t.count };
    if (!opt) {
      const free = pricing.mode === 'free';
      return { ...base, label: 'Teilnahme', unit_amount_cents: free ? 0 : null, total_cents: free ? 0 : null };
    }
    const x = opt.price;
    const flat = x.unit === 'flat';
    return {
      ...base, label: flat ? `Pauschale ${x.group.label}` : `Teilnahme ${x.group.label}`,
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

/**
 * Buchung oder Anfrage anlegen. → { id, token, status }
 * opts: { source: 'public' | 'api', files: Uploads (multer) }
 */
async function create(occurrenceId, body, { source = 'public', files = [] } = {}) {
  const ctx = await formContext(occurrenceId);
  if (!ctx.open) {
    const msg = ctx.availability.state === 'full' ? 'Der Termin ist leider ausgebucht.'
      : ctx.isRequest ? 'Für diesen Termin sind keine Anfragen mehr möglich.' : 'Dieser Termin ist nicht (mehr) buchbar.';
    throw new ValidationError({ booking: msg });
  }
  if (text(body.bk_hp)) throw new ValidationError({ booking: 'Die Anfrage konnte nicht verarbeitet werden.' }); // Falle für Bots
  const r = readBooking(body, ctx);
  const ext = await extensions.read(body, { occurrence: ctx.occurrence, participants: r.participants, files }, ctx.sections);
  const errors = { ...r.errors, ...ext.errors };
  if (Object.keys(errors).length) throw new ValidationError(errors);

  const o = ctx.occurrence;
  const id = crypto.randomUUID();
  const token = newToken();
  const participantIds = r.participants.map(() => crypto.randomUUID());
  const items = r.tickets ? buildTicketItems(r.tickets, ctx.pricing) : buildItems(r.participants, participantIds, ctx.pricing);
  const need = r.quantity;
  const total = totalOf(items);

  const result = await withTransaction(async (conn) => {
    await repo.lockOccurrence(conn, o.id);
    const counts = (await repo.seatCounts([o.id], conn))[o.id];
    let status;
    if (ctx.isRequest) status = 'requested';
    else {
      const left = o.capacity ? o.capacity - counts.taken : Infinity;
      if (need <= left) status = 'confirmed';
      else if (o.waitlist_enabled && left <= 0) status = 'waitlisted';
      else if (left > 0) throw new ValidationError({ participants: `Es ${left === 1 ? 'ist nur noch 1 Platz' : `sind nur noch ${left} Plätze`} frei.` });
      else throw new ValidationError({ booking: 'Der Termin ist leider ausgebucht.' });
    }
    const year = new Date().getFullYear();
    const n = await repo.nextNumber(conn, 'booking', String(year));
    const booking = {
      ...r.booker, quantity: need, number: `${config.booking.numberPrefix}-${year}-${String(n).padStart(5, '0')}`, access_token: token,
      occurrence_id: o.id, kind: ctx.isRequest ? 'request' : 'booking', status,
      price_fixed_at: ctx.isRequest ? ctx.setting.price_fixed_at : 'booking',
      currency: config.currency, total_cents: total, payment_method: 'invoice',
      payment_status: status === 'confirmed' && total > 0 ? 'open' : 'none',
      terms_accepted_at: ctx.termsUrl ? new Date() : null, source,
      confirmed_at: status === 'confirmed' ? new Date() : null,
    };
    await repo.insert(conn, id, booking);
    await repo.insertParticipants(conn, id, r.participants.map((p, i) => ({ ...p, id: participantIds[i] })));
    await repo.replaceItems(conn, id, items);
    await extensions.save(conn, { id, ...booking, occurrence: o }, participantIds, ext.values);
    return { id, token, status, number: booking.number };
  });
  await events.emit('booking.created', { id: result.id, status: result.status });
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
  const items = await repo.itemsFor(b.id);
  return { booking: b, participants, items, taxes: taxBreakdown(items), total: b.total_cents };
}

/** Preise neu berechnen (Anfrage mit „Preis gilt bei Bestätigung“) */
async function repriceItems(b, participants, items) {
  const pricing = await pricingFor(b.occurrence_id);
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
    return buildTicketItems(tickets, pricing);
  }
  const ps = participants.map((p) => ({ ...p, price: choice(p) }));
  return buildItems(ps, participants.map((p) => p.id), pricing);
}

/** opts: { allowOverbooking, notify: Person benachrichtigen (Vorgabe ja) } */
async function confirm(id, { allowOverbooking = false, notify = true } = {}, user) {
  const b = await getOr404(id);
  if (!['requested', 'waitlisted', 'pending'].includes(b.status)) throw new ValidationError({ action: 'Nur Anfragen, Wartelisten- und offene Buchungen lassen sich bestätigen.' });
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
      status: 'confirmed', confirmed_at: new Date(), total_cents: total,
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

/** opts.body: Formular (Felder der Erweiterungen, z. B. Stornogebühr) */
async function cancel(id, user, { notify = true, body = {} } = {}) {
  const b = await getOr404(id);
  if (['declined', 'cancelled'].includes(b.status)) throw new ValidationError({ action: 'Die Buchung ist bereits beendet.' });
  const v = { status: 'cancelled', cancelled_at: new Date() };
  if (b.payment_status === 'open') v.payment_status = 'none';
  await withTransaction(async (conn) => {
    await repo.update(conn, id, v, user.id);
    await extensions.onCancel(conn, { ...b, ...v }, body || {}, user);
  });
  await events.emit('booking.cancelled', { id, notify, userId: user.id });
}

async function setPayment(id, status, user) {
  const b = await getOr404(id);
  if (!['open', 'paid', 'refunded'].includes(status)) throw new ValidationError({ action: 'Unbekannter Zahlungsstatus.' });
  if (status === 'paid' && !(b.total_cents > 0)) throw new ValidationError({ action: 'Für diese Buchung ist nichts zu zahlen.' });
  await withTransaction((conn) => repo.update(conn, id, { payment_status: status, paid_at: status === 'paid' ? new Date() : null }, user.id));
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
  body.message = s(j && j.message);
  if (bk.participates) { body.self = '1'; body.self_price = s(bk.price); }
  const ps = Array.isArray(j && j.participants) ? j.participants.slice(0, MAX_PARTICIPANTS + 1) : [];
  ps.forEach((p, i) => {
    const x = p && typeof p === 'object' ? p : {};
    body[`p${i}_first`] = s(x.first_name); body[`p${i}_last`] = s(x.last_name); body[`p${i}_email`] = s(x.email); body[`p${i}_price`] = s(x.price);
  });
  // Nur Anzahl: quantity (ein Preis) oder tickets: [{ price, quantity }]
  if (j && j.quantity != null) body.quantity = s(j.quantity);
  if (j && Array.isArray(j.tickets)) j.tickets.forEach((t) => { if (t && typeof t === 'object') body[`qty_${s(t.price)}`] = s(t.quantity); });
  if (j && j.terms_accepted === true) body.terms = '1';
  return body;
}

function toApi(d) {
  const b = d.booking;
  return {
    id: b.id, number: b.number, kind: b.kind, status: b.status, status_text: STATUSES[b.status], quantity: b.quantity,
    occurrence: { id: b.occurrence_id, event_title: b.event_title, first_date: b.first_date, last_date: b.last_date },
    participants: d.participants.map((p) => ({ first_name: p.first_name, last_name: p.last_name })),
    items: d.items.map((it) => ({ label: it.label, price_group: it.price_group_label, location: it.location_name, persons: it.persons, quantity: it.quantity, unit_amount: it.unit_amount_cents, total: it.total_cents, tax_rate: it.tax_rate })),
    currency: b.currency, total: b.total_cents, total_text: b.total_cents == null ? null : money(b.total_cents),
    payment: { method: b.payment_method, status: b.payment_status },
    created_at: b.created_at,
  };
}

module.exports = {
  STATUSES, PAYMENT_STATUSES, PAYMENT_METHODS, money, extensions,
  formContext, emptyForm, qtyField, echo, create, getOr404, details, confirm, decline, cancel, setPayment, saveNote,
  bodyFromJson, toApi, taxBreakdown,
};
