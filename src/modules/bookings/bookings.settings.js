const config = require('../../config');
const i18n = require('../../lib/i18n');
const repo = require('./bookings.repository');
const occRepo = require('../events/occurrences.repository');
const occService = require('../events/occurrences.service');
const { text, int } = require('../../lib/input');
const systems = require('./booking-systems');
const codes = require('../../lib/codes');
const occurrenceCancel = require('./occurrence-cancel');

// Buchungsart: an der Veranstaltung, Termine erben sie oder haben eine eigene.

const MODES = {
  direct: 'Direkt buchen',
  request: 'Nur Anfrage',
  external: 'Externes Buchungssystem',
  none: 'Keine Buchung (nur Information)',
};
const PRICE_FIXED = { request: 'bei der Anfrage', confirmation: 'bei der Bestätigung' };
// Was je Person abgefragt wird
const PARTICIPANT_MODES = { names: 'Namen aller Teilnehmenden', quantity: 'Nur die Anzahl (z. B. Tickets)' };
// Wie bezahlt wird (Online nur mit dem Modul payments und einem eingerichteten Anbieter)
const PAYMENT_OPTIONS = { invoice: 'Nur auf Rechnung', online: 'Nur online', both: 'Online oder auf Rechnung (zur Wahl)' };
const NONE = { mode: 'none', external_system_id: null, event_requests: 0, price_fixed_at: config.booking.priceFixedAt, participant_mode: 'names', payment_options: 'invoice', approval_required: 0, ticket_action: null, ticket_mail: 0,
  salutation_required: 0, company_required: 0, participant_email_required: 0, max_per_booking: null,
  manage_edit: 0, manage_cancel: 0, manage_cancel_persons: 0, manage_days: null };
// Technische Obergrenze Personen je Buchung, wenn die Buchungsart keine eigene Höchstzahl hat
const HARD_MAX = 500;
/** Höchstzahl Personen je Buchung einer Einstellung */
const maxPerBooking = (s) => (s && s.max_per_booking) || HARD_MAX;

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

/** Externe Systeme zu Einstellungen { id: Einstellung } in einer Sprache → { systemId: Eintrag } */
const systemsFor = (settingsById, lang) => systems.byIds(Object.values(settingsById).map((s) => s && s.external_system_id), lang);

/** Auswahl im Formular: aktive Einträge plus der gerade eingestellte */
async function systemOptions(current) {
  return (await systems.list()).filter((s) => s.is_active || s.id === current)
    .map((s) => ({ value: s.id, label: `${s.name}${s.url ? '' : ' (ohne Link)'}${s.is_active ? '' : ' – deaktiviert'}` }));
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
async function readSettings(body) {
  const errors = {};
  const mode = MODES[body.booking_mode] ? body.booking_mode : null;
  if (!mode) return { settings: null, errors };
  const s = { mode, external_system_id: null, price_fixed_at: PRICE_FIXED[body.booking_price_fixed_at] ? body.booking_price_fixed_at : config.booking.priceFixedAt,
    participant_mode: body.booking_participant_mode === 'quantity' && mode !== 'external' ? 'quantity' : 'names',
    payment_options: PAYMENT_OPTIONS[body.booking_payment_options] ? body.booking_payment_options : 'invoice',
    // Nur bei direkter Buchung: neue Buchungen erst nach Freigabe bestätigt
    approval_required: body.booking_approval_required === '1' && mode === 'direct' ? 1 : 0,
    // Tickets mit Code (lib/codes): Aktion beim Scannen, z. B. Check-in; Mail an jede Person
    ticket_action: (mode === 'direct' || mode === 'request') && codes.known(text(body.booking_ticket_action) || '') ? text(body.booking_ticket_action) : null,
    ticket_mail: 0,
    // Nur an der Veranstaltung gespeichert
    event_requests: body.booking_event_requests === '1' && (mode === 'direct' || mode === 'request') ? 1 : 0,
    event_request_min: null,
  };
  // Mindestanzahl immer speichern (nur an der Veranstaltung); sie wirkt, sobald Anfragen ohne Termin erlaubt sind
  if (mode === 'direct' || mode === 'request') {
    const min = int(body.booking_event_request_min, { min: 1, max: 50 });
    if (min.error) errors.booking_event_request_min = min.error;
    s.event_request_min = min.value;
  }
  s.ticket_mail = s.ticket_action && body.booking_ticket_mail === '1' && s.participant_mode === 'names' ? 1 : 0;
  // Pflichtangaben und Höchstzahl je Buchung
  s.salutation_required = 0; s.company_required = 0; s.participant_email_required = 0; s.max_per_booking = null;
  if (mode === 'direct' || mode === 'request') {
    s.salutation_required = body.booking_salutation_required === '1' ? 1 : 0;
    s.company_required = body.booking_company_required === '1' ? 1 : 0;
    s.participant_email_required = body.booking_participant_email_required === '1' ? 1 : 0;
    const max = int(body.booking_max_per_booking, { min: 1, max: HARD_MAX });
    if (max.error) errors.booking_max_per_booking = max.error;
    s.max_per_booking = max.value;
  }
  // Selbst verwalten über den Link der Buchung
  s.manage_edit = 0; s.manage_cancel = 0; s.manage_cancel_persons = 0; s.manage_days = null;
  if (mode === 'direct' || mode === 'request') {
    s.manage_edit = body.booking_manage_edit === '1' ? 1 : 0;
    s.manage_cancel = body.booking_manage_cancel === '1' ? 1 : 0;
    s.manage_cancel_persons = body.booking_manage_cancel_persons === '1' && s.participant_mode === 'names' ? 1 : 0;
    const days = int(body.booking_manage_days, { min: 0, max: 365 });
    if (days.error) errors.booking_manage_days = days.error;
    s.manage_days = days.value;
  }
  if (mode === 'external') {
    s.external_system_id = text(body.booking_external_system);
    if (!s.external_system_id) errors.booking_external_system = 'Bitte ein Buchungssystem wählen.';
    else if (!(await systems.find(s.external_system_id))) errors.booking_external_system = 'Dieses Buchungssystem gibt es nicht (mehr).';
  }
  return { settings: s, errors };
}

/** Formularwerte aus einer Einstellung oder den Eingaben */
function formValues(s, body) {
  if (body) {
    return {
      mode: body.booking_mode || '', external_system_id: body.booking_external_system || '',
      price_fixed_at: body.booking_price_fixed_at || config.booking.priceFixedAt,
      participant_mode: body.booking_participant_mode || 'names',
      payment_options: body.booking_payment_options || 'invoice',
      approval_required: body.booking_approval_required === '1',
      ticket_action: body.booking_ticket_action || '',
      ticket_mail: body.booking_ticket_mail === '1',
      event_requests: body.booking_event_requests === '1',
      event_request_min: body.booking_event_request_min || '',
      salutation_required: body.booking_salutation_required === '1',
      company_required: body.booking_company_required === '1',
      participant_email_required: body.booking_participant_email_required === '1',
      max_per_booking: body.booking_max_per_booking || '',
      manage_edit: body.booking_manage_edit === '1',
      manage_cancel: body.booking_manage_cancel === '1',
      manage_cancel_persons: body.booking_manage_cancel_persons === '1',
      manage_days: body.booking_manage_days || '',
    };
  }
  return {
    mode: s ? s.mode : '', external_system_id: (s && s.external_system_id) || '',
    price_fixed_at: (s && s.price_fixed_at) || config.booking.priceFixedAt,
    participant_mode: (s && s.participant_mode) || 'names',
    payment_options: (s && s.payment_options) || 'invoice',
    approval_required: !!(s && s.approval_required),
    ticket_action: (s && s.ticket_action) || '',
    ticket_mail: !!(s && s.ticket_mail),
    event_requests: !!(s && s.event_requests),
    event_request_min: s && s.event_request_min ? String(s.event_request_min) : '',
    salutation_required: !!(s && s.salutation_required),
    company_required: !!(s && s.company_required),
    participant_email_required: !!(s && s.participant_email_required),
    max_per_booking: s && s.max_per_booking ? String(s.max_per_booking) : '',
    manage_edit: !!(s && s.manage_edit),
    manage_cancel: !!(s && s.manage_cancel),
    manage_cancel_persons: !!(s && s.manage_cancel_persons),
    manage_days: s && s.manage_days != null ? String(s.manage_days) : '',
  };
}

/** Sind an der Veranstaltung Anfragen ohne Termin erlaubt? (Einstellung der Veranstaltung) */
const allowsEventRequests = (s) => !!s && !!s.event_requests && (s.mode === 'direct' || s.mode === 'request');

/** Kurzbeschreibung für „Von der Veranstaltung: …“; system: Eintrag des externen Systems */
const describe = (s, system = null) => {
  if (!s) return MODES.none;
  let t = MODES[s.mode] || s.mode;
  if (s.mode === 'direct' && s.approval_required) t += ', Freigabe notwendig';
  if (s.mode === 'request') t += `, Preis gilt ${PRICE_FIXED[s.price_fixed_at]}`;
  if ((s.mode === 'direct' || s.mode === 'request') && s.participant_mode === 'quantity') t += ', nur Anzahl';
  if ((s.mode === 'direct' || s.mode === 'request') && s.ticket_action) {
    const a = codes.action(s.ticket_action);
    t += `, Tickets mit QR-Code (${a ? a.label : s.ticket_action}${s.ticket_mail ? ', per Mail an jede Person' : ''})`;
  }
  if ((s.mode === 'direct' || s.mode === 'request') && s.payment_options && s.payment_options !== 'invoice') t += `, ${PAYMENT_OPTIONS[s.payment_options]}`;
  if (s.mode === 'external' && system) t += `: ${system.name}`;
  if (s.mode === 'direct' || s.mode === 'request') {
    const req = [s.salutation_required && 'Anrede', s.company_required && 'Firma', s.participant_email_required && 'E-Mail je Person'].filter(Boolean);
    if (req.length) t += `, Pflicht: ${req.join(', ')}`;
    if (s.max_per_booking) t += `, höchstens ${s.max_per_booking} Personen je Buchung`;
    const manage = [s.manage_edit && 'Personen ändern', s.manage_cancel && 'stornieren', s.manage_cancel_persons && 'einzelne Personen stornieren'].filter(Boolean);
    if (manage.length) t += `, selbst verwalten: ${manage.join(', ')} (${s.manage_days ? `bis ${s.manage_days} Tage vor Beginn` : 'bis zum Beginn'})`;
  }
  if (allowsEventRequests(s)) t += `, Anfragen ohne Termin möglich${s.event_request_min > 1 ? ` (ab ${s.event_request_min} Personen)` : ''}`;
  return t;
};

function makeExtensions(isEnabled) {
  /* ---------- Veranstaltung ---------- */
  const eventExt = {
    name: 'booking',
    isEnabled,
    formView: 'bookings/_settings_form',
    publicView: 'bookings/_event_public',

    async form(entity, body) {
      const s = entity && entity.id ? (await repo.eventSettings([entity.id]))[entity.id] : null;
      const values = formValues(s, body);
      const openRequests = entity && entity.id ? (await repo.openEventRequests([entity.id]))[entity.id] || 0 : 0;
      return { child: false, modes: MODES, priceFixed: PRICE_FIXED, participantModes: PARTICIPANT_MODES, paymentOptions: PAYMENT_OPTIONS, values,
        systems: await systemOptions(values.external_system_id), openRequests, eventId: entity && entity.id, ticketActions: codes.actionsFor('booking_ticket') };
    },

    async read(body) {
      if (body.booking_present !== '1') return { values: undefined, errors: {} };
      const r = await readSettings(body);
      return { values: { settings: r.settings }, errors: r.errors };
    },

    async save(conn, id, values) {
      if (!values) return;
      await repo.saveSettings(conn, 'event_booking', 'event_id', id, values.settings);
    },

    async copy(conn, fromId, toId) {
      await repo.copySettings(conn, 'event_booking', 'event_id', fromId, toId);
    },

    /** { mode, system } für Listen und API; system nur bei externem Buchungssystem */
    async output(ids, { lang = i18n.MAIN } = {}) {
      const s = await repo.eventSettings(ids);
      const sys = await systemsFor(s, lang);
      return Object.fromEntries(ids.map((id) => {
        const x = s[id];
        const out = { mode: x ? x.mode : 'none', event_request: allowsEventRequests(x) };
        if (out.event_request) out.request_api_url = `/api/events/${id}/requests`;
        if (x && x.mode === 'external') out.system = systems.toApi(sys[x.external_system_id], {});
        return [id, out];
      }));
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
      const openRequests = (await repo.openEventRequests([entity.event_id]))[entity.event_id] || 0;
      if (entity.id) {
        const c = (await repo.seatCounts([entity.id]))[entity.id];
        summary = { ...c, total: await repo.countForOccurrence(entity.id) };
      }
      return {
        child: true, own: isOwn, modes: MODES, priceFixed: PRICE_FIXED, participantModes: PARTICIPANT_MODES, paymentOptions: PAYMENT_OPTIONS,
        inherited: describe(parent, parent && parent.external_system_id ? await systems.find(parent.external_system_id) : null), summary,
        occurrenceId: entity.id, openRequests, eventId: entity.event_id, ticketActions: codes.actionsFor('booking_ticket'),
        values: formValues(own || parent, body),
        systems: await systemOptions(formValues(own || parent, body).external_system_id),
      };
    },

    async read(body) {
      if (body.booking_present !== '1') return { values: undefined, errors: {} };
      if (body.booking_own !== '1') return { values: { settings: null }, errors: {} };
      const r = await readSettings(body);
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

    /** Absagen: auf Wunsch alle Buchungen stornieren und benachrichtigen */
    cancelView: 'bookings/_occurrence_cancel',
    cancelForm: occurrenceCancel.form,
    onCancelled: occurrenceCancel.run,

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
      const sys = await systemsFor(settings, lang);
      const occs = await occRepo.list({ ids });
      const counts = await repo.seatCounts(ids);
      const out = {};
      for (const o of occs) {
        const s = settings[o.id];
        const a = availability(o, counts[o.id], { ignoreCapacity: s.mode === 'external' });
        const base = { mode: s.mode, state: a.state, seats_left: a.seats_left, opens_at: a.opens_at, closes_at: a.closes_at };
        if (s.mode === 'external') {
          // Ohne Adresse: kein Knopf (can_book false), nur Beschriftung als Kennzeichnung und Hinweis
          const system = systems.toApi(sys[s.external_system_id], o);
          const url = system ? system.url : null;
          out[o.id] = { ...base, label: (system && system.label) || i18n.t(lang, 'book.btn.external'), url, note: system ? system.note : null, system, can_book: !!url && a.can_book };
        }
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

module.exports = {
  HARD_MAX, maxPerBooking, MODES, PRICE_FIXED, PARTICIPANT_MODES, PAYMENT_OPTIONS, resolve, availability, allowsEventRequests, makeExtensions };
