const access = require('../../lib/access');
const modules = require('../../lib/modules');
const repo = require('./bookings.repository');

// Termin abgesagt: auf Wunsch alle offenen Buchungen und Anfragen stornieren und die Buchenden benachrichtigen
// (Mail „Termin abgesagt“, Vorlage occurrence_cancelled). Hängt über cancelSections/onCancelled an den Terminen.

const OPEN = ['received', 'requested', 'waitlisted', 'pending', 'confirmed'];
const service = () => require('./bookings.service');
const payments = () => require('../payments/payments.service');

const openBookings = async (occurrenceId) => (await repo.list({ occurrenceId, limit: 100000 })).filter((b) => OPEN.includes(b.status));

/** Online bezahlter Betrag, der sich über den Anbieter erstatten lässt */
async function refundableOnline(b) {
  if (b.payment_status !== 'paid' || !modules.isEnabled('payments')) return 0;
  return (await payments().refundable(b.order_id)).total;
}

/** Geht die Mail hinaus? Modul an und Vorlage nicht ausgeschaltet */
async function mailsOn() {
  if (!modules.isEnabled('messages')) return false;
  return !!(await require('../messages/messages.service').getTemplate('occurrence_cancelled')).is_active;
}

/** Daten für den Abschnitt unter „Absagen“, null ohne offene Buchungen */
async function form(entity, user) {
  const list = await openBookings(entity.id);
  if (!list.length) return null;
  let online = 0;
  let onlineCents = 0;
  let manual = 0;
  for (const b of list.filter((x) => x.payment_status === 'paid')) {
    const cents = await refundableOnline(b);
    if (cents > 0) { online += 1; onlineCents += cents; } else if (b.payment_method === 'invoice' || b.payment_method === 'online') manual += 1;
  }
  return {
    count: list.length, online, onlineCents, manual, mails: await mailsOn(),
    again: entity.status === 'cancelled',
    past: !!entity.ends_at && new Date(entity.ends_at) < new Date(),
    canCancel: access.can(user, 'bookings', 'write'), canRefund: access.can(user, 'payments', 'write'),
    occurrenceId: entity.id,
  };
}

// Termine, deren Buchungen gerade storniert werden (Doppelklick)
const running = new Set();

/**
 * Nach dem Absagen. body: cancel_bookings = 1 storniert, refund_online = 1 erstattet Online-Zahlungen voll.
 * Jede Buchung einzeln: Scheitert eine, bleiben die anderen storniert. → string[] Meldungen
 */
async function run(occurrenceId, body, user) {
  if (body.cancel_bookings !== '1') return [];
  if (!access.can(user, 'bookings', 'write')) return ['Die Buchungen wurden nicht storniert: Dafür fehlt Ihnen das Recht „Buchungen bearbeiten“.'];
  const refund = body.refund_online === '1';
  if (refund && !access.can(user, 'payments', 'write')) return ['Die Buchungen wurden nicht storniert: Für Erstattungen fehlt Ihnen das Recht „Online-Zahlungen bearbeiten“.'];
  if (running.has(occurrenceId)) return ['Die Buchungen werden gerade storniert. Bitte laden Sie die Seite in Kürze neu.'];
  running.add(occurrenceId);
  try {
    const failed = [];
    for (const b of await openBookings(occurrenceId)) {
      try {
        const cents = refund ? await refundableOnline(b) : 0;
        await service().cancel(b.id, user, { body: cents > 0 ? { refund: '1' } : {}, occurrenceCancelled: true });
      } catch (err) {
        console.error(`Termin ${occurrenceId} abgesagt: Buchung ${b.number} nicht storniert:`, err);
        failed.push(b.number);
      }
    }
    return failed.length ? [`Nicht storniert werden konnte${failed.length === 1 ? '' : 'n'}: ${failed.join(', ')}. Bitte öffnen Sie ${failed.length === 1 ? 'diese Buchung' : 'diese Buchungen'} und stornieren Sie dort.`] : [];
  } finally {
    running.delete(occurrenceId);
  }
}

module.exports = { form, run };
