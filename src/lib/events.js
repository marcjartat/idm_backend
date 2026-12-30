// Ereignisse im Ablauf (z. B. „Buchung bestätigt“), auf die andere Module reagieren, ohne dass der
// Auslöser sie kennt. Ausgelöst wird nach dem Speichern (nach dem Commit). Ein Fehler in einem
// Empfänger wird protokolliert und bricht weder den Auslöser noch andere Empfänger ab.
//
// Bekannte Ereignisse:
//   booking.created    { id, status, source, notify, userId }  Buchung oder Anfrage angelegt (notify/userId bei source admin)
//   booking.confirmed  { id, from, notify, userId, via }  from: vorheriger Status; via: 'payment' = durch Online-Zahlung
//   booking.paid       { id }                         Online-Zahlung zu einer schon bestätigten Buchung
//   booking.expired    { id }                         nicht bezahlt, Plätze wieder frei
//   booking.declined   { id, notify, userId }
//   booking.cancelled  { id, notify, userId, by, from, refundOnline, refundManual, occurrenceCancelled, refunded }
//                      occurrenceCancelled: weil der Termin abgesagt ist; refunded: Online-Erstattung ist eingereiht
//   order.confirmed    { id, itemId, notify, userId }  Position eines Auftrags fest zugesagt (nach dem Ereignis ihres Moduls);
//                      bei Räumen, die nur online bezahlt werden, erst mit der Zahlung
//   order.changed      { id, itemId, notify, userId }  Betrag eines Auftrags geändert, z. B. Person storniert
//   order.cancelled    { id, itemId, notify, userId }  Position storniert
//   room.requested     { id, source }                 Raum angefragt (room-booking)
//   room.booked        { id }                         Raum direkt gebucht und fest (bei Online-Zahlung: bezahlt)
//   room.decided       { id, status, notify, userId, by } zugesagt, abgesagt oder storniert; by: 'booker' = selbst storniert
//   cart.placed        { cartId, orderId (direkt Gebuchtes oder null), pending }  Warenkorb abgeschickt (orders/cart)
//   order.expired      { id }                         Warenkorb-Auftrag nicht bezahlt, alles wieder frei
//   Mit cart: true gehört ein Ereignis zu einem Warenkorb: Die Person bekommt dafür eine gemeinsame Mail (orders/mails).
//   proof.rejected     { id, bookingId, notify, userId }  Nachweis abgelehnt
// In einer gemeinsamen Transaktion (withTransaction.shared) warten die Ereignisse, bis sie abgeschlossen ist.
const { shared } = require('../db/pool');

const handlers = new Map();

function on(name, fn) {
  if (!handlers.has(name)) handlers.set(name, []);
  handlers.get(name).push(fn);
}

async function emit(name, payload) {
  const s = shared();
  if (s) { s.after.push(() => emit(name, payload)); return; }
  for (const fn of handlers.get(name) || []) {
    try {
      await fn(payload);
    } catch (err) {
      console.error(`Ereignis ${name}: Empfänger fehlgeschlagen:`, err);
    }
  }
}

module.exports = { on, emit };
