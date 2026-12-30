// Zusagen und Direktbuchungen nacheinander: Zwei Personen dürfen denselben Raum nicht gleichzeitig bekommen. Gesperrt wird der Standort,
// weil sich Räume, Stockwerke und Kombinationen darin überschneiden können.
const { withTransaction } = require('../../db/pool');
const { line } = require('../../lib/line');
const locations = require('../locations/locations.service');

/** Standorte zu diesen Orten, sortiert */
async function rootsOf(ids) {
  const { byId } = await locations.loadTree();
  return [...new Set(ids.filter((id) => byId.has(id)).map((id) => locations.rootOf(byId.get(id)).id))].sort();
}

/** ids: Orte. fn(conn) läuft in einer Transaktion; was andere davor gespeichert haben, ist dann sichtbar */
const withRooms = (ids, fn) => line('rooms', async () => {
  const roots = await rootsOf(ids);
  return withTransaction(async (conn) => {
    for (const id of roots) await conn.query('SELECT id FROM locations WHERE id = ? FOR UPDATE', [id]);
    return fn(conn);
  });
});

module.exports = { withRooms, rootsOf };
