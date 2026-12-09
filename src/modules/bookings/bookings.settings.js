const config = require('../../config');
const i18n = require('../../lib/i18n');
const repo = require('./bookings.repository');
const occRepo = require('../events/occurrences.repository');
const occService = require('../events/occurrences.service');
const { text } = require('../../lib/input');

// Buchungsart: an der Veranstaltung, Termine erben sie oder haben eine eigene.

const MODES = {
  direct: 'Direkt buchen',
  request: 'Nur Anfrage',
  external: 'Externes Buchungssystem (Link)',
  none: 'Keine Buchung (nur Information)',
};
const PRICE_FIXED = { request: 'bei der Anfrage', confirmation: 'bei der Bestätigung' };
// Was je Person abgefragt wird
const PARTICIPANT_MODES = { names: 'Namen aller Teilnehmenden', quantity: 'Nur die Anzahl (z. B. Tickets)' };
// Wie bezahlt wird (Online nur mit dem Modul payments und einem eingerichteten Anbieter)
const PAYMENT_OPTIONS = { invoice: 'Nur auf Rechnung', online: 'Nur online', both: 'Online oder auf Rechnung (zur Wahl)' };
const NONE = { mode: 'none', external_url: null, external_label: null, price_fixed_at: config.booking.priceFixedAt, participant_mode: 'names', payment_options: 'invoice' };

/** Wirksame Buchungsart je Termin: { id: { ...Einstellung, inherited } } */
async function resolve(occurrenceIds) {
  if (!occurrenceIds.length) return {};
  const own = await repo.occurrenceSettings(occurrenceIds);
  const eventOf = await occRepo.eventIdsFor(occurrenceIds);
  const ev = await repo.eventSettings([...new Set(Object.values(eventOf))]);
  const out = {};
  for (const id of occurrenceIds) {
    if (own[id]) out[id] = { ...own[id], inherited: false };
    else out[id] = { ...(ev[eventOf[id]] || NONE), inherited: true };
  }
  return out;
}

/** Link zum externen System mit ersetzten Platzhaltern */
function externalUrl(s, o) {
  if (!s.external_url) return null;
  const map = { occurrence_id: o.id, event_slug: o.event_slug || '', date: o.first_date || '' };
  return s.external_url.replace(/\{(occurrence_id|event_slug|date)\}/g, (m, k) => encodeURIComponent(map[k]));
}

/**
 * Öffentlicher Buchungsstand eines Termins.
 * state: open | waitlist | full | not_yet_open | closed | cancelled | past | unpublished
 */
function availability(o, counts, { ignoreCapacity = false } = {}) {
  const reg = occService.registration(o);
  const taken = counts ? counts.taken : 0;
  // Extern: Plätze verwaltet das fremde System
  const left = o.capacity && !ignoreCapacity ? Math.max(0, o.capacity - taken) : null;
  let state = reg.state;
  if (state === 'open' && o.status !== 'published') state = 'unpublished';
  if (state === 'open' && left === 0) state = o.waitlist_enabled ? 'waitlist' : 'full';
  return { state, seats_left: left, opens_at: reg.opens_at, closes_at: reg.closes_at, can_book: state === 'open' || state === 'waitlist' };
}

/** Eingaben des Formularabschnitts lesen. → { settings | null, errors } */
function readSettings(body) {
  const errors = {};
  const mode = MODES[body.booking_mode] ? body.booking_mode : null;
  if (!mode) return { settings: null, errors };
  const s = { mode, external_url: null, external_label: null, price_fixed_at: PRICE_FIXED[body.booking_price_fixed_at] ? body.booking_price_fixed_at : config.booking.priceFixedAt,
    participant_mode: body.booking_participant_mode === 'quantity' && mode !== 'external' ? 'quantity' : 'names',
    payment_options: PAYMENT_OPTIONS[body.booking_payment_options] ? body.booking_payment_options : 'invoice',
  };
  if (mode === 'external') {
    s.external_url = text(body.booking_external_url);
    s.external_label = text(body.booking_external_label);
    if (!s.external_url) errors.booking_external_url = 'Bitte die Adresse des Buchungssystems angeben.';
    else if (!/^https?:\/\/[^\s]+$/i.test(s.external_url) || s.external_url.length > 1000)
      errors.booking_external_url = 'Bitte eine Adresse mit http:// oder https:// angeben (höchstens 1000 Zeichen).';
    if (s.external_label && s.external_label.length > 100) errors.booking_external_label = 'Höchstens 100 Zeichen.';
  }
  return { settings: s, errors };
}

/** Formularwerte aus einer Einstellung oder den Eingaben */
function formValues(s, body) {
  if (body) {
    return {
      mode: body.booking_mode || '', external_url: body.booking_external_url || '', external_label: body.booking_external_label || '',
      price_fixed_at: body.booking_price_fixed_at || config.booking.priceFixedAt,
      participant_mode: body.booking_participant_mode || 'names',
      payment_options: body.booking_payment_options || 'invoice',
    };
  }
  return {
    mode: s ? s.mode : '', external_url: (s && s.external_url) || '', external_label: (s && s.external_label) || '',
    price_fixed_at: (s && s.price_fixed_at) || config.booking.priceFixedAt,
    participant_mode: (s && s.participant_mode) || 'names',
    payment_options: (s && s.payment_options) || 'invoice',
  };
}

const describe = (s) => {
  if (!s) return MODES.none;
  let t = MODES[s.mode] || s.mode;
  if (s.mode === 'request') t += `, Preis gilt ${PRICE_FIXED[s.price_fixed_at]}`;
  if ((s.mode === 'direct' || s.mode === 'request') && s.participant_mode === 'quantity') t += ', nur Anzahl';
  if ((s.mode === 'direct' || s.mode === 'request') && s.payment_options && s.payment_options !== 'invoice') t += `, ${PAYMENT_OPTIONS[s.payment_options]}`;
  if (s.mode === 'external' && s.external_url) t += `: ${s.external_url}`;
  return t;
};

function makeExtensions(isEnabled) {
  /* ---------- Veranstaltung ---------- */
  const eventExt = {
    name: 'booking',
    isEnabled,
    formView: 'bookings/_settings_form',

    async form(entity, body) {
      const s = entity && entity.id ? (await repo.eventSettings([entity.id]))[entity.id] : null;
      return { child: false, modes: MODES, priceFixed: PRICE_FIXED, participantModes: PARTICIPANT_MODES, paymentOptions: PAYMENT_OPTIONS, values: formValues(s, body) };
    },

    async read(body) {
      if (body.booking_present !== '1') return { values: undefined, errors: {} };
      const r = readSettings(body);
      return { values: { settings: r.settings }, errors: r.errors };
    },

    async save(conn, id, values) {
      if (!values) return;
      await repo.saveSettings(conn, 'event_booking', 'event_id', id, values.settings);
    },

    async copy(conn, fromId, toId) {
      await repo.copySettings(conn, 'event_booking', 'event_id', fromId, toId);
    },

    /** { mode } für Listen und API */
    async output(ids) {
      const s = await repo.eventSettings(ids);
      return Object.fromEntries(ids.map((id) => [id, { mode: s[id] ? s[id].mode : 'none' }]));
    },
  };

  /* ---------- Termin ---------- */
  const occurrenceExt = {
    name: 'booking',
    isEnabled,
    formView: 'bookings/_settings_form',
    publicView: 'bookings/_occurrence_public',

    async form(entity, body) {
      const own = entity.id ? (await repo.occurrenceSettings([entity.id]))[entity.id] : null;
      const parent = (await repo.eventSettings([entity.event_id]))[entity.event_id] || null;
      const isOwn = body ? body.booking_own === '1' : !!own;
      let summary = null;
      if (entity.id) {
        const c = (await repo.seatCounts([entity.id]))[entity.id];
        summary = { ...c, total: await repo.countForOccurrence(entity.id) };
      }
      return {
        child: true, own: isOwn, modes: MODES, priceFixed: PRICE_FIXED, participantModes: PARTICIPANT_MODES, paymentOptions: PAYMENT_OPTIONS, inherited: describe(parent), summary,
        occurrenceId: entity.id,
        values: formValues(own || parent, body),
      };
    },

    async read(body) {
      if (body.booking_present !== '1') return { values: undefined, errors: {} };
      if (body.booking_own !== '1') return { values: { settings: null }, errors: {} };
      const r = readSettings(body);
      if (!r.settings) r.errors.booking_mode = 'Bitte eine Buchungsart wählen.';
      return { values: { settings: r.settings }, errors: r.errors };
    },

    async save(conn, id, values) {
      if (!values) return;
      await repo.saveSettings(conn, 'event_occurrence_booking', 'occurrence_id', id, values.settings);
    },

    async copy(conn, fromId, toId) {
      await repo.copySettings(conn, 'event_occurrence_booking', 'occurrence_id', fromId, toId);
    },

    /** Termine mit Buchungen lassen sich nicht löschen */
    async deleteErrors(id) {
      const n = await repo.countForOccurrence(id);
      return n ? [`Zu diesem Termin gibt es ${n} Buchung(en) bzw. Anfrage(n). Bitte absagen statt löschen.`] : [];
    },

    /** { mode, label, url, state, seats_left, … } je Termin für öffentliche Ansicht und API */
    async output(ids, { lang = i18n.MAIN } = {}) {
      if (!ids.length) return {};
      lang = i18n.pick(lang);
      const settings = await resolve(ids);
      const occs = await occRepo.list({ ids });
      const counts = await repo.seatCounts(ids);
      const out = {};
      for (const o of occs) {
        const s = settings[o.id];
        const a = availability(o, counts[o.id], { ignoreCapacity: s.mode === 'external' });
        const base = { mode: s.mode, state: a.state, seats_left: a.seats_left, opens_at: a.opens_at, closes_at: a.closes_at };
        if (s.mode === 'external') out[o.id] = { ...base, label: s.external_label || i18n.t(lang, 'book.btn.external'), url: externalUrl(s, o), can_book: a.can_book };
        else if (s.mode === 'direct' || s.mode === 'request') {
          out[o.id] = {
            ...base,
            label: i18n.t(lang, s.mode === 'request' ? 'book.btn.request' : a.state === 'waitlist' ? 'book.btn.waitlist' : 'book.btn.book'),
            participant_mode: s.participant_mode || 'names',
            url: `/buchen/${o.id}`,
            api_url: `/api/occurrences/${o.id}/bookings`,
            can_book: s.mode === 'request' ? !['cancelled', 'past', 'unpublished', 'closed', 'not_yet_open'].includes(a.state) : a.can_book,
          };
        } else out[o.id] = { mode: 'none' };
      }
      return out;
    },
  };

  return { eventExt, occurrenceExt };
}

module.exports = { MODES, PRICE_FIXED, PARTICIPANT_MODES, PAYMENT_OPTIONS, resolve, availability, externalUrl, makeExtensions };
