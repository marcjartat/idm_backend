// Buchung ändern und stornieren: Buchende über den Link ihrer Buchung (soweit die Buchungsart es erlaubt,
// bis zur Frist) und die Verwaltung (immer, solange die Buchung läuft).
//   - Person ändern bzw. austauschen: Anrede, Name, E-Mail und was Erweiterungen je Person abfragen
//     (z. B. Buchungsfragen). Neuer Name = andere Person: Erweiterungen reagieren (z. B. Nachweise neu einreichen).
//   - Person stornieren: Platz frei, ihre Positionen entfallen, die Summe sinkt; Erweiterungen stellen die
//     Rechnung neu aus und erstatten die Differenz einer Online-Zahlung. Die letzte Person: ganze Buchung stornieren.
//   - Ganze Buchung stornieren: wie in der Verwaltung, ohne Gebühr, Online-Zahlung wird ganz erstattet.
// Jede Änderung löst booking.changed aus (Mails an die buchende Person und, wenn sie selbst geändert hat, ans Team).
const { withTransaction } = require('../../db/pool');
const repo = require('./bookings.repository');
const settings = require('./bookings.settings');
const addons = require('../orders/addons');
const extensions = require('./booking-extensions');
const service = require('./bookings.service');
const flow = require('../orders/flow');
const orders = require('../orders/orders.repository');
const events = require('../../lib/events');
const i18n = require('../../lib/i18n');
const { text, lengthErrors } = require('../../lib/input');
const { isAddress } = require('../../lib/mailer');
const { HttpError, ValidationError } = require('../../lib/errors');

const DAY = 86400000;
// Laufende Buchungen, an denen sich Personen ändern lassen
const LIVE = ['received', 'requested', 'waitlisted', 'confirmed'];

/** Wirksame Buchungsart einer Buchung (des Termins, ohne Termin der Veranstaltung) oder null */
async function settingFor(b) {
  if (b.occurrence_id) return (await settings.resolve([b.occurrence_id]))[b.occurrence_id];
  return (await repo.eventSettings([b.event_id]))[b.event_id] || null;
}

/**
 * Was Buchende jetzt selbst tun dürfen → { until, can_edit, can_cancel, can_cancel_persons }.
 * until: Frist (Beginn minus Tage) oder null ohne Termin. Offene Anfragen lassen sich auch nach der Frist zurückziehen.
 */
async function state(b, participants = null) {
  const out = { enabled: false, until: null, can_edit: false, can_cancel: false, can_cancel_persons: false };
  const s = await settingFor(b);
  if (!s || !['direct', 'request'].includes(s.mode) || !(s.manage_edit || s.manage_cancel || s.manage_cancel_persons)) return out;
  out.enabled = true;
  if (b.starts_at) out.until = new Date(new Date(b.starts_at).getTime() - (s.manage_days || 0) * DAY);
  if (b.occurrence_status === 'cancelled' || !LIVE.includes(b.status)) return out;
  const inTime = !out.until || Date.now() < out.until.getTime();
  const open = b.status !== 'confirmed';
  const persons = (participants || await repo.participantsFor(b.id)).length;
  out.can_cancel = !!s.manage_cancel && (open || inTime);
  out.can_edit = !!s.manage_edit && inTime && persons > 0;
  out.can_cancel_persons = !!s.manage_cancel_persons && inTime && persons > 1;
  return out;
}

/* ---------- Person ändern ---------- */

/**
 * Formular „Person ändern“: Person, Pflichtangaben, Abschnitte der Erweiterungen, bisherige Werte.
 * Felder: pe_salutation, pe_first, pe_last, pe_email, dazu die der Erweiterungen (Index e).
 */
async function editContext(b, participantId, { lang = i18n.MAIN, admin = false } = {}) {
  const participants = await repo.participantsFor(b.id);
  const p = participants.find((x) => x.id === participantId);
  if (!p) throw new HttpError(404, 'Person nicht gefunden');
  const s = await settingFor(b);
  const salutations = await require('../salutations/salutations.service').options(lang);
  const required = {
    salutation: !admin && !!s && !!s.salutation_required && !!salutations,
    participant_email: !admin && !!s && !!s.participant_email_required,
  };
  const sections = await extensions.editSections(b, p, { admin });
  const form = { pe_salutation: p.salutation || '', pe_first: p.first_name, pe_last: p.last_name, pe_email: p.email || '' };
  for (const sec of sections) Object.assign(form, sec.form);
  // participantView der Erweiterungen erwartet die Daten unter ext
  return { booking: b, participant: p, participants, salutations, required, sections, form, lang, admin };
}

/** JSON einer Änderung (PATCH) → Formularfelder; nicht Angegebenes bleibt wie bisher */
function bodyFromJson(ctx, json) {
  const body = { ...ctx.form };
  const j = json && typeof json === 'object' && !Array.isArray(json) ? json : {};
  const s = (v) => (v == null ? '' : typeof v === 'object' ? '' : String(v));
  for (const [k, f] of [['salutation', 'pe_salutation'], ['first_name', 'pe_first'], ['last_name', 'pe_last'], ['email', 'pe_email']]) {
    if (Object.prototype.hasOwnProperty.call(j, k)) body[f] = s(j[k]);
  }
  extensions.editJson(j, body, ctx.sections);
  return body;
}

const sameText = (a, b) => (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();
const nameOf = (p) => `${p.first_name} ${p.last_name}`;

/**
 * Person ändern. by: 'booker' (über den Link, nur wenn erlaubt) oder 'admin'. body: Formularfelder (siehe editContext).
 * → { changed }
 */
async function updateParticipant(b, participantId, body, { by = 'admin', user = null, lang = null, notify = true, ctx = null } = {}) {
  lang = i18n.pick(lang || b.lang);
  const T = (key, vars) => i18n.t(lang, key, vars);
  ctx = ctx || await editContext(b, participantId, { lang, admin: by === 'admin' });
  const p = ctx.participant;
  if (by === 'booker' && !(await state(b, ctx.participants)).can_edit) throw new ValidationError({ manage: T('manage.err.not_allowed') });
  if (by === 'admin' && !LIVE.includes(b.status) && b.status !== 'pending') throw new ValidationError({ manage: 'Die Buchung ist beendet.' });

  const errors = {};
  const v = { salutation: text(body.pe_salutation), first_name: text(body.pe_first), last_name: text(body.pe_last), email: text(body.pe_email) };
  if (ctx.salutations) {
    if (v.salutation && !ctx.salutations.some((x) => x.key === v.salutation)) errors.pe_salutation = T('booking.err.salutation_invalid');
    else if (!v.salutation && ctx.required.salutation) errors.pe_salutation = T('booking.err.salutation');
  } else v.salutation = p.salutation || null; // Modul aus: Anrede bleibt
  if (!v.first_name) errors.pe_first = T('booking.err.first_name');
  if (!v.last_name) errors.pe_last = T('booking.err.last_name');
  if (!v.email && ctx.required.participant_email) errors.pe_email = T('booking.err.email');
  else if (v.email && !isAddress(v.email)) errors.pe_email = T('booking.err.email_invalid');
  const limits = { first_name: 100, last_name: 100, email: 320 };
  for (const k of Object.keys(lengthErrors(v, limits))) errors[{ first_name: 'pe_first', last_name: 'pe_last', email: 'pe_email' }[k]] = T('booking.err.max_chars', { max: limits[k] });
  const ext = await extensions.editRead(body, { participant: p, lang, admin: by === 'admin' }, ctx.sections);
  extensions.mergeErrors(errors, ext.errors);
  if (Object.keys(errors).length) throw new ValidationError(errors);

  const nameChanged = !sameText(v.first_name, p.first_name) || !sameText(v.last_name, p.last_name);
  const baseChanged = nameChanged || v.first_name !== p.first_name || v.last_name !== p.last_name
    || (v.salutation || null) !== (p.salutation || null) || (v.email || null) !== (p.email || null);
  let changed = false;
  await withTransaction(async (conn) => {
    await repo.lockBooking(conn, b.id);
    if (baseChanged) {
      await repo.updateParticipant(conn, p.id, v);
      // Positionen tragen den Namen (Rechnungen bleiben, wie sie sind)
      await conn.query('UPDATE booking_items SET label = ? WHERE booking_id = ? AND participant_id = ?',
        [i18n.t(i18n.pick(b.lang), 'booking.item.participation', { name: nameOf(v) }).slice(0, 255), b.id, p.id]);
      await extensions.onParticipantChange(conn, b, p, { ...p, ...v, nameChanged });
    }
    const extChanged = await extensions.editSave(conn, b, p, ext.values);
    changed = baseChanged || extChanged;
    if (changed) await repo.update(conn, b.id, { updated_at: new Date() }, user ? user.id : null);
  });
  if (changed) {
    await events.emit('booking.changed', {
      id: b.id, by, notify, userId: user ? user.id : null,
      change: { type: 'participant_updated', participantId: p.id, before: nameOf(p), after: nameOf(v), nameChanged },
    });
  }
  return { changed };
}

/* ---------- Betrag nachziehen ---------- */

/**
 * Nach geänderten Preiszeilen (Person storniert, Zusätze) in derselben Transaktion: Rabatt, Summe, Wertgutschein, Zahlungsstatus,
 * Rechnung und Erstattung. items: die übrigen Preiszeilen samt Zusätzen, values: weitere Spalten der Buchung
 * → { refundOnline, refundManual, opened: jetzt erst etwas zu zahlen }
 */
async function settle(conn, b, items, { by = 'admin', user = null, participant = null, note = '', values = {} }) {
  // Auftrag mit mehreren Positionen: Gutschein, Rechnung und Erstattung gelten für ihn, nicht für die Buchung allein
  const before = flow.isManaged(b) ? await orders.findById(b.order_id, conn) : null;
  const result = { refundOnline: 0, refundManual: 0, opened: false };
  let rest = items;
  const userId = user ? user.id : null;
  // Rabattcode: Rabatt auf die neue Summe (Prozent neu gerechnet, Betrag höchstens die Summe), auch unter dem Mindestbetrag
  const vs = b.voucher_id ? require('../vouchers/vouchers.service') : null;
  if (vs && rest.some((it) => it.kind === 'discount')) rest = vs.applyDiscount(rest, await vs.findById(b.voucher_id), i18n.pick(b.lang), { ignoreMin: true });
  const oldTotal = b.total_cents;
  const newTotal = rest.some((it) => it.total_cents == null) ? null : rest.reduce((s, it) => s + it.total_cents, 0);
  if (b.payment_status === 'paid' && newTotal > (oldTotal || 0)) throw new ValidationError({ addons: 'Schon bezahlt: Ein Aufpreis lässt sich nicht mehr verrechnen. Bitte ohne Berechnung (Preis 0) ergänzen oder eine eigene Buchung anlegen.' });
  await repo.replaceItems(conn, b.id, rest);
  if (before) {
    await repo.update(conn, b.id, { ...values, total_cents: newTotal }, userId);
    return flow.settle(conn, before, { user, by, note });
  }
  const v = { ...values, total_cents: newTotal };
  // Wertgutschein: höchstens die neue Summe bleibt angerechnet, der Rest geht zurück auf den Gutschein.
  // Bar bzw. online Bezahltes wird zuerst erstattet.
  const oldCover = b.voucher_cents || 0;
  const newCover = newTotal == null ? oldCover : Math.min(oldCover, Math.max(0, newTotal));
  if (newCover !== oldCover) {
    v.voucher_cents = newCover;
    await vs.release(conn, b.voucher_id, b.order_id, oldCover - newCover, { userId, note });
  }
  const newDue = newTotal == null ? null : newTotal - newCover;
  if (b.payment_status === 'open' && !(newTotal > 0)) v.payment_status = 'none';
  else if (b.payment_status === 'open' && newCover > 0 && newDue <= 0) Object.assign(v, { payment_status: 'paid', paid_at: new Date(), payment_method: 'voucher' });
  else if (b.payment_status === 'none' && newTotal > 0 && b.payment_method !== 'external' && ['received', 'confirmed'].includes(b.status)) {
    v.payment_status = 'open';
    result.opened = b.status === 'confirmed';
  }
  await repo.update(conn, b.id, v, userId);
  if (oldTotal != null && newTotal != null && newTotal !== oldTotal) {
    // Zu erstatten: bisher bar bzw. online bezahlt minus, was davon noch zu zahlen bleibt
    const refund = b.payment_status === 'paid' ? Math.max(0, (oldTotal - oldCover) - newDue) : 0;
    if (b.payment_method === 'online') result.refundOnline = refund;
    else result.refundManual = refund;
    await extensions.onReduce(conn, { ...b, ...v }, { participant, oldTotal, newTotal, refund, by, user });
  }
  return result;
}

/* ---------- Person stornieren ---------- */

/** Person stornieren. by: 'booker' (nur wenn erlaubt) oder 'admin'. → { refundOnline, refundManual } in Cent */
async function cancelParticipant(b, participantId, { by = 'admin', user = null, lang = null, notify = true } = {}) {
  lang = i18n.pick(lang || b.lang);
  const T = (key, vars) => i18n.t(lang, key, vars);
  const participants = await repo.participantsFor(b.id);
  const p = participants.find((x) => x.id === participantId);
  if (!p) throw new HttpError(404, 'Person nicht gefunden');
  if (by === 'booker' && !(await state(b, participants)).can_cancel_persons) throw new ValidationError({ manage: T('manage.err.not_allowed') });
  if (!LIVE.includes(b.status)) throw new ValidationError({ manage: by === 'admin' ? 'Personen lassen sich nur bei bestätigten und eingegangenen Buchungen, Anfragen und Wartelisten-Einträgen stornieren.' : T('manage.err.not_allowed') });
  if (participants.length < 2) throw new ValidationError({ manage: T('manage.err.last_person') });

  const result = { refundOnline: 0, refundManual: 0 };
  await withTransaction(async (conn) => {
    await repo.lockBooking(conn, b.id);
    const fresh = await repo.participantsFor(b.id, { conn });
    if (!fresh.some((x) => x.id === p.id)) throw new ValidationError({ manage: T('manage.err.already_cancelled') });
    if (fresh.length < 2) throw new ValidationError({ manage: T('manage.err.last_person') });
    await repo.updateParticipant(conn, p.id, { cancelled_at: new Date() });
    await repo.replaceItems(conn, b.id, (await repo.itemsFor(b.id, conn)).filter((it) => it.participant_id !== p.id));
    await addons.personCancelled(conn, b.id, p.id);
    const r = await settle(conn, b, await repo.itemsFor(b.id, conn), { by, user, participant: p, note: `${nameOf(p)} storniert`, values: { quantity: Math.max(1, b.quantity - 1) } });
    result.refundOnline = r.refundOnline;
    result.refundManual = r.refundManual;
  });
  await events.emit('booking.changed', {
    id: b.id, by, notify, userId: user ? user.id : null,
    change: { type: 'participant_cancelled', participantId: p.id, name: nameOf(p), ...result },
  });
  await events.emit('order.changed', { id: b.order_id, itemId: b.id, notify, userId: user ? user.id : null });
  return result;
}

/* ---------- Ganze Buchung ---------- */

/** Buchende stornieren die ganze Buchung bzw. ziehen die Anfrage zurück (nur wenn erlaubt) */
async function cancelByBooker(b, { lang = null } = {}) {
  lang = i18n.pick(lang || b.lang);
  if (!(await state(b)).can_cancel) throw new ValidationError({ manage: i18n.t(lang, 'manage.err.not_allowed') });
  await service.cancel(b.id, null, { notify: true, by: 'booker' });
}

module.exports = { settle, state, settingFor, editContext, bodyFromJson, updateParticipant, cancelParticipant, cancelByBooker };
