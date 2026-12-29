// Zusagen und Direktbuchungen nacheinander: Zwei Personen dürfen denselben Raum nicht gleichzeitig bekommen. Gesperrt wird der Standort,
// weil sich Räume, Stockwerke und Kombinationen darin überschneiden können.
const { withTransaction } = require('../../db/pool');
const locations = require('../locations/locations.service');

// Im selben Prozess in einer Reihe: Wer wartet, soll keine Verbindung belegen, die der Vordere noch zum Lesen braucht.
let last = Promise.resolve();
function inLine(fn) {
  const run = last.then(fn, fn);
  last = run.catch(() => {});
  return run;
}

/** ids: Orte. fn(conn) läuft in einer Transaktion; was andere davor gespeichert haben, ist dann sichtbar */
const withRooms = (ids, fn) => inLine(async () => {
  const { byId } = await locations.loadTree();
  const roots = [...new Set(ids.filter((id) => byId.has(id)).map((id) => locations.rootOf(byId.get(id)).id))].sort();
  return withTransaction(async (conn) => {
    for (const id of roots) await conn.query('SELECT id FROM locations WHERE id = ? FOR UPDATE', [id]);
    return fn(conn);
  });
});

module.exports = { withRooms };
