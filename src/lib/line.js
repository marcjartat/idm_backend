// Warteschlangen im selben Prozess: Was um dasselbe konkurriert (Bestand, Räume), läuft nacheinander. Wer wartet, soll keine
// Verbindung belegen, die der Vordere noch zum Lesen braucht. Gegen andere Prozesse schützen die Sperren in der Transaktion.
const { shared } = require('../db/pool');

const tails = new Map();

/** fn ausführen, wenn alle davor in der Schlange name fertig sind. Verschachtelt immer in der Reihenfolge stock, rooms */
function line(name, fn) {
  if (shared()) return fn(); // wer eine gemeinsame Transaktion führt, hat sich vorher angestellt
  const last = tails.get(name) || Promise.resolve();
  const run = last.then(fn, fn);
  tails.set(name, run.catch(() => {}));
  return run;
}

module.exports = { line };
