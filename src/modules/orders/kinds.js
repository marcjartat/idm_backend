const modules = require('../../lib/modules');

/*
 * Arten von Positionen. Ein Modul, das etwas verkauft, meldet hier an, was Rechnung, Zahlung, Gutscheine und
 * Nachrichten über seine Positionen wissen müssen. Diese kennen dadurch nur Aufträge und keine Buchungen, Räume …
 *
 *   kind, module            Wert in order_items.kind; Modul, zu dem die Seiten gehören
 *   label                   Bezeichnung für den Zahlungsanbieter, z. B. „Buchung“
 *   table, inactive         Tabelle mit derselben id und Spalte status; Status, in denen nichts mehr läuft
 *                           (solche Aufträge verbrauchen keinen Rabattcode)
 *   async load(id, { conn, lang }) → { title, from, to, status, status_text, state, hold_until? } oder null
 *                           title, status_text in der Sprache lang (ohne: Deutsch); from, to: Zeitraum (JJJJ-MM-TT) oder null
 *                           state: open     angefragt bzw. noch nicht zugesagt
 *                                  waiting  wartet auf die Online-Zahlung (auch verfallen, lässt sich noch bezahlen)
 *                                  fixed    fest zugesagt: Rechnung möglich
 *                                  ended    abgelehnt oder storniert
 *   async lines(id, conn)   → Preiszeilen: [{ label, unit, quantity, persons, total_cents, tax_rate, location_name?, price_group_label? }]
 *   async describe(ids)     → { [id]: { title, status, status_text, discount_cents? } } für Listen
 *   adminUrl(id)            Seite in der Verwaltung
 *   async renderAdmin(req, res, id, { errors, status })    dieselbe Seite mit Fehlermeldung
 *   pagePath(token)         Seite des Kunden in dieser App
 *   pageUrl(token)          Adresse für den Kunden (eigenes Frontend oder diese App)
 *   async renderPublic(req, res, { errors, status })       Seite des Kunden mit Fehlermeldung (req.params.token)
 * Nur wenn online bezahlt werden kann:
 *   async payable(id)       → Anbieter [{ key, label, hint }] oder null
 *   async hold(id, provider)       vor einem Zahlungsversuch (wieder) reservieren; wirft ValidationError, wenn nichts mehr frei ist
 *   async markPaid(id, { provider })  Geld ist da: Auftrag als bezahlt vermerken, Wartendes fest zusagen
 */
const kinds = new Map();

function registerKind(def) {
  if (kinds.has(def.kind)) throw new Error(`Positionsart ${def.kind} ist doppelt angemeldet`);
  kinds.set(def.kind, def);
}

const get = (kind) => kinds.get(kind) || null;
const isOn = (kind) => kinds.has(kind) && (!kinds.get(kind).module || modules.isEnabled(kinds.get(kind).module));

/** SQL: Läuft die Position (Alias alias von order_items) noch? */
function activeSql(alias) {
  const parts = [...kinds.values()].filter((k) => k.table).map((k) => `(${alias}.kind = '${k.kind}' AND EXISTS (SELECT 1 FROM ${k.table} x
    WHERE x.id = ${alias}.id AND x.status NOT IN (${k.inactive.map((s) => `'${s}'`).join(', ')})))`);
  return parts.length ? `(${parts.join(' OR ')})` : 'FALSE';
}

module.exports = { registerKind, get, isOn, activeSql };
