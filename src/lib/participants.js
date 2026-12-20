// Teilnehmerseite je Termin (Modul bookings, /admin/participants/:id): andere Module hängen Bereiche an.
//
// registerPanel({
//   key: 'checkin', module: 'checkin', order: 10,
//   async load(occurrence, rows, { user, query }) → data | null,   null = auf diesem Termin nicht anzeigen
//   view: 'checkin/_participants_panel',     Teilansicht über der Tabelle (bekommt panel, data, occurrence, back)
//   cell: 'checkin/_participants_cell',      optional: eigene Spalte je Zeile (bekommt zusätzlich row)
//   cellLabel: 'Check-in',
//   hideColumns: ['checked_in'],             Spalten aus lib/reports, die die eigene Spalte auf der Seite ersetzt
//   notices: { checked: 'Eingecheckt.' },    Hinweise nach Aktionen (?notice=checked); Fehler kommen als ?error=Text
// })
// Aktionen der Bereiche schicken im Formular back mit (Adresse der Seite) und leiten dorthin zurück.
const modules = require('./modules');

const panels = [];

function registerPanel(p) {
  if (!p || !p.key || typeof p.load !== 'function' || !p.view) throw new Error('Bereich braucht key, load und view');
  panels.push({ order: 100, hideColumns: [], ...p });
}

/** Bereiche eines Termins: [{ ...panel, data }] */
async function load(occurrence, rows, opts) {
  const out = [];
  for (const p of panels.filter((x) => !x.module || modules.isEnabled(x.module)).sort((a, b) => a.order - b.order)) {
    const data = await p.load(occurrence, rows, opts);
    if (data) out.push({ ...p, data });
  }
  return out;
}

module.exports = { registerPanel, load };
