// Wo ein Produkt als Zusatz angeboten wird: an Veranstaltung oder Termin, Ort oder Raumkombination. Je Produkt gilt die nächste Angabe
// (Termin vor Veranstaltung, Raum vor Stockwerk vor Standort); „none“ nimmt ein geerbtes Angebot zurück.
const repo = require('./products.repository');
const { text, int } = require('../../lib/input');

const MODES = { optional: 'Wählbar', preselected: 'Wählbar, schon angehakt', required: 'Immer dabei' };
const PER = { booking: 'je Buchung', person: 'je Person' };
const COLUMN_TEXT = { event_id: 'der Veranstaltung', occurrence_id: 'dem Termin', location_id: 'einem Ort darüber', combination_id: 'der Kombination' };

/** Geltende Angebote. levels: vom nächsten zum entferntesten → [{ product_id, mode, per, until_days, level }] */
async function resolve(levels, conn) {
  const by = new Map();
  for (const r of (await repo.offersAt(levels, conn)).sort((a, b) => a.level - b.level)) if (!by.has(r.product_id)) by.set(r.product_id, r);
  return [...by.values()].filter((r) => r.mode !== 'none');
}

/** Formularzeilen of<i>_product, _mode, _per, _until */
const rawRows = (body) => Object.keys(body).map((k) => /^of(\d+)_product$/.exec(k)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => a - b)
  .map((i) => ({ index: i, product: String(body[`of${i}_product`] || ''), mode: String(body[`of${i}_mode`] || ''), per: String(body[`of${i}_per`] || ''), until: String(body[`of${i}_until`] || '') }));

/** Daten für products/_offers. column, id: worum es geht; levels: Ebenen darüber */
async function form(column, id, levels, body = null) {
  const products = await repo.list();
  const name = (pid) => (products.find((p) => p.id === pid) || { name: '?' }).name;
  const own = id ? await repo.offersAt([{ column, id }]) : [];
  const rows = body ? rawRows(body) : own.map((r, i) => ({ index: i, product: r.product_id, mode: r.mode, per: r.per, until: r.until_days == null ? '' : String(r.until_days) }));
  const used = new Set(rows.map((r) => r.product));
  const inherited = levels.length ? await resolve(levels) : [];
  return {
    rows, modes: levels.length ? { ...MODES, none: 'Hier nicht anbieten' } : MODES, per: PER,
    inherited: inherited.map((r) => ({ id: r.product_id, name: name(r.product_id), mode: MODES[r.mode], per: PER[r.per], until_days: r.until_days, from: COLUMN_TEXT[levels[r.level].column] })),
    products: products.filter((p) => p.is_active || used.has(p.id)).map((p) => ({ value: p.id, label: p.name + (p.group_label ? ` (${p.group_label})` : '') + (p.is_active ? '' : ' – deaktiviert') })),
  };
}

/** → { values: [Zeilen] oder null (Abschnitt nicht im Formular), errors } */
async function read(body) {
  if (body.offers_present !== '1') return { values: null, errors: {} };
  const errors = {};
  const known = new Set((await repo.list()).map((p) => p.id));
  const seen = new Set();
  const values = [];
  for (const r of rawRows(body)) {
    if (!text(r.product)) continue;
    const days = int(r.until, { min: 0, max: 3650 });
    if (!known.has(r.product)) errors[`of${r.index}`] = 'Dieses Produkt gibt es nicht mehr.';
    else if (seen.has(r.product)) errors[`of${r.index}`] = 'Dieses Produkt steht schon weiter oben.';
    else if (days.error) errors[`of${r.index}`] = `Tage vor Beginn: ${days.error}`;
    seen.add(r.product);
    values.push({ product_id: r.product, mode: MODES[r.mode] || r.mode === 'none' ? r.mode : 'optional', per: PER[r.per] ? r.per : 'booking', until_days: days.value });
  }
  return { values, errors };
}

/** Erweiterung für Veranstaltungen bzw. Termine. levelsOf(entity): Ebenen darüber */
const extension = (column, levelsOf, isEnabled) => ({
  name: 'addons', isEnabled, formView: 'products/_offers',
  form: (entity, body) => form(column, entity && entity.id, levelsOf(entity), body),
  read,
  save: async (conn, id, values) => { if (values) await repo.saveOffers(conn, column, id, values); },
  copy: (conn, fromId, toId) => repo.copyOffers(conn, column, fromId, toId),
});

module.exports = { MODES, PER, resolve, form, read, extension };
