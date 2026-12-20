// Ermittlung der gültigen Preise. Reine Funktionen ohne Datenbank, damit Ausgabe und später
// die Buchung dieselbe Regel verwenden.
//
// Regel: Eine Preiszeile gilt, wenn alle ihre Bedingungen erfüllt sind (Buchungszeitraum,
// Terminzeitraum, Ort). Gelten mehrere Zeilen derselben Preisgruppe, gewinnt die mit der
// niedrigsten Gesamtsumme für die angefragte Menge; bei Gleichstand die weiter oben stehende.
const config = require('../../config');
const time = require('../../lib/time');

const UNITS = ['piece', 'hour', 'day', 'flat'];
const MODES = ['prices', 'free', 'on_request', 'external'];

/**
 * Kontext eines Termins (vom Zielmodul geliefert):
 *   { firstDate: 'YYYY-MM-DD', timezone, days: Anzahl Tage, hours: Stunden gesamt oder null (unbekannt),
 *     locationIds: verwendete Orte }
 */

/** Menge zu einer Einheit; null = nicht berechenbar (z. B. Stunden ohne feste Zeiten) */
function quantity(unit, ctx, persons) {
  switch (unit) {
    case 'piece': return persons;
    case 'flat': return 1;
    case 'day': return ctx.days ? persons * ctx.days : null;
    case 'hour': return ctx.hours ? persons * ctx.hours : null;
    default: return null;
  }
}

/** Letzter Buchungstag einer Zeile ('YYYY-MM-DD') oder null */
function bookableUntil(row, ctx) {
  const dates = [];
  if (row.booking_until) dates.push(row.booking_until);
  if (row.booking_until_days != null && ctx.firstDate) dates.push(time.addDays(ctx.firstDate, -row.booking_until_days));
  return dates.length ? dates.sort()[0] : null;
}

/** Gelten die zeitlichen Bedingungen? today: 'YYYY-MM-DD' in der Zeitzone des Termins */
function timeMatches(row, ctx, today) {
  if (row.booking_from && today < row.booking_from) return false;
  const until = bookableUntil(row, ctx);
  if (until && today > until) return false;
  if (row.date_from && (!ctx.firstDate || ctx.firstDate < row.date_from)) return false;
  if (row.date_until && (!ctx.firstDate || ctx.firstDate > row.date_until)) return false;
  return true;
}

/** Ort place liegt in loc (gleich oder darunter)? tree: Ortsbaum aus locations.loadTree() */
function within(tree, place, loc) {
  for (let n = tree.byId.get(place); n; n = n.parent_id ? tree.byId.get(n.parent_id) : null) if (n.id === loc) return true;
  return false;
}

/**
 * Orte, nach denen sich die Preise eines Termins unterscheiden: Orte aus Preiszeilen, die zum Termin
 * passen (ein Ort des Termins, ein Bereich darin oder ein übergeordneter Ort).
 * → { variants: [locationId], general: true, wenn es auch Plätze ohne eigenen Ortspreis gibt }
 */
function placeVariants(rows, ctx, tree) {
  const occ = ctx.locationIds || [];
  const relevant = (loc) => occ.some((o) => within(tree, o, loc) || within(tree, loc, o));
  const variants = [...new Set(rows.filter((r) => r.location_id && relevant(r.location_id)).map((r) => r.location_id))];
  // Allgemein: mindestens ein Ort des Termins ist durch keine Variante abgedeckt (oder der Termin hat keinen Ort)
  const general = !occ.length || occ.some((o) => !variants.some((v) => within(tree, o, v)));
  return { variants, general };
}

/** Passt eine Zeile zu einem gebuchten Platz? place null = allgemein (nur Zeilen ohne Ort) */
function placeMatches(row, place, tree) {
  if (!row.location_id) return true;
  return place != null && within(tree, place, row.location_id);
}

/**
 * Gültige Preise eines Termins: je Preisgruppe und Ort die günstigste Zeile.
 *   rows     Preiszeilen (Repository), bereits die wirksame Liste (eigene oder geerbte)
 *   ctx      Kontext des Termins
 *   opts     { persons = 1, today, publicOnly, tree, place }
 *            place: nur für diesen Platz (Buchung); ohne place alle Varianten (Ausgabe)
 * → [{ row, place, quantity, total, valid_until }] nach Gruppe und Ort sortiert
 */
function effective(rows, ctx, { persons = 1, today = null, publicOnly = false, tree, place } = {}) {
  const day = today || time.todayIn(ctx.timezone || config.timezone);
  const usable = rows.filter((r) => (!publicOnly || r.is_public) && timeMatches(r, ctx, day));
  let places;
  // Ausgabe: Preisgruppen ohne Ort in einer Bedingung nur einmal (ohne Ort), nur Gruppen mit Ort je Ort
  let located = null;
  let general = true;
  if (place !== undefined) places = [place];
  else {
    const pv = placeVariants(usable, ctx, tree);
    located = new Set(usable.filter((r) => r.location_id).map((r) => r.price_group_id));
    general = pv.general;
    places = [null, ...pv.variants];
  }
  const out = [];
  for (const p of places) {
    const best = new Map(); // Gruppe → Treffer
    for (const r of usable) {
      if (located) {
        if (p == null && !general && located.has(r.price_group_id)) continue;
        if (p != null && !located.has(r.price_group_id)) continue;
      }
      if (!placeMatches(r, p, tree)) continue;
      const q = quantity(r.unit, ctx, persons);
      if (q == null) continue;
      const total = Math.round(r.amount_cents * q);
      const cur = best.get(r.price_group_id);
      if (!cur || total < cur.total) best.set(r.price_group_id, { row: r, place: p, quantity: q, total, valid_until: bookableUntil(r, ctx) });
    }
    out.push(...[...best.values()].sort((a, b) => a.row.group_sort - b.row.group_sort || a.row.group_label.localeCompare(b.row.group_label)));
  }
  return out;
}

/** Netto aus Brutto in Cent */
const netOf = (gross, rate) => Math.round(gross / (1 + rate / 100));

module.exports = { UNITS, MODES, quantity, bookableUntil, timeMatches, placeVariants, effective, netOf, within };
