// Zusätze zu einer Position (order_addons): Mittagessen zum Seminar, Beamer zum Saal. Sie folgen ihrer Position: Wird diese
// storniert, gelten sie nicht mehr. Ihr Betrag steckt in order_items.total_cents, solange sie „dabei“ sind (active).
// Offene (requested) entscheidet das Team einzeln, bis dahin zählen sie nicht mit.
//
// Was angeboten wird und ob genug da ist, weiß nur das Modul products; es meldet sich mit setProvider an. Ohne das Modul
// bleiben gespeicherte Zusätze sichtbar und auf der Rechnung, neue gibt es nicht. provider:
//   isEnabled()
//   async form(context)              → Angebot { view, participantView, offers, priced } oder null
//        context: { levels: [{ column, id }] vom nächsten zum entferntesten, price: Preiskontext (pricing.calc) oder null,
//                   periods: [{ from, to }] in ms oder null, names: je Person wählbar, external, admin, lang }
//   choose(data, body, { participants: [{ index, id, group }], quantity, group, lang })  → { rows, errors, sum }
//   fromJson(json, body, data)       JSON der API in Formularfelder übersetzen
//   api(data, lang)                  → Teil der API
//   async lock(conn, productIds)     Zeilen sperren; in der Transaktion vor jedem Lesen ohne Sperre
//   offersView, offersForm(column, id, levels, body), offersRead(body), offersSave(conn, column, id, rows)   Angebot an einem Ort pflegen
//   async check(conn, { itemId, rows, periods, lang, message })  wirft ValidationError (addons), wenn etwas nicht mehr da ist; message(Name, möglich): eigener Text
const crypto = require('crypto');
const config = require('../../config');
const db = require('../../db/pool');
const i18n = require('../../lib/i18n');

const STATUSES = { requested: 'Offen', active: 'Dabei', declined: 'Abgelehnt', cancelled: 'Storniert' };
const FIELDS = ['participant_id', 'product_id', 'label', 'quantity', 'by_persons', 'unit', 'units', 'unit_amount_cents', 'total_cents', 'tax_rate', 'price_group_key', 'price_group_label', 'status'];

let provider = null;
const setProvider = (p) => { provider = p; };
const on = () => (provider && provider.isEnabled() ? provider : null);

/* ---------- Angebot und Auswahl ---------- */

const NONE = { rows: [], errors: {}, sum: 0 };
const form = async (context) => (on() ? provider.form(context) : null);
const choose = (data, body, ctx) => (data && on() ? provider.choose(data, body, ctx) : NONE);
const fromJson = (json, body, data) => { if (data && on()) provider.fromJson(json, body, data); };
const api = (data, lang) => (data && on() ? provider.api(data, lang) : null);

const productIds = (rows) => [...new Set(rows.filter((r) => r.status === 'active' && r.product_id).map((r) => r.product_id))].sort();
// Im selben Prozess in einer Reihe: Wer auf den Bestand wartet, soll keine Verbindung belegen, die der Vordere noch braucht
let last = Promise.resolve();
/** fn (samt Transaktion) nacheinander ausführen, wenn es um Produkte geht */
function inLine(rows, fn) {
  if (!on() || !productIds(rows).length) return fn();
  const run = last.then(fn, fn);
  last = run.catch(() => {});
  return run;
}

/** Bestand der Produkte sperren. In der Transaktion vor jedem Lesen ohne Sperre, sonst sieht check veraltete Zahlen */
async function lock(conn, rows) {
  const ids = productIds(rows);
  if (ids.length && on()) await provider.lock(conn, ids);
}
/** Reicht der Bestand? Vor dem festen Zusagen und dem Halten. force: trotzdem */
async function check(conn, { itemId, rows, periods, force = false, lang = i18n.MAIN, message = null }) {
  if (!force && productIds(rows).length && on()) await provider.check(conn, { itemId, rows: rows.filter((r) => r.status === 'active'), periods, lang, message });
}

/* ---------- Gespeichert ---------- */

const hydrate = (r) => ({ ...r, by_persons: !!r.by_persons, units: Number(r.units), tax_rate: r.tax_rate == null ? null : Number(r.tax_rate) });

async function list(itemIds, conn = db) {
  const ids = [].concat(itemIds);
  if (!ids.length) return [];
  const [rows] = await conn.query('SELECT * FROM order_addons WHERE item_id IN (?) ORDER BY item_id, sort_order, created_at', [ids]);
  return rows.map(hydrate);
}
const active = async (itemId, conn = db) => (await list(itemId, conn)).filter((r) => r.status === 'active');
const sumOf = (rows) => rows.filter((r) => r.status === 'active').reduce((s, r) => s + (r.total_cents || 0), 0);
const sum = async (itemId, conn = db) => sumOf(await list(itemId, conn));

/** SQL: Betrag der Zusätze einer Position (Alias von order_items) */
const sumSql = (alias) => `(SELECT CAST(COALESCE(SUM(ad.total_cents), 0) AS SIGNED) FROM order_addons ad WHERE ad.item_id = ${alias}.id AND ad.status = 'active')`;

async function insert(conn, itemId, rows) {
  if (!rows.length) return;
  const [[r]] = await conn.query('SELECT COALESCE(MAX(sort_order) + 1, 0) AS n FROM order_addons WHERE item_id = ?', [itemId]);
  await conn.query(`INSERT INTO order_addons (id, item_id, ${FIELDS.join(', ')}, sort_order) VALUES ?`,
    [rows.map((x, i) => [x.id || crypto.randomUUID(), itemId, ...FIELDS.map((f) => (x[f] === undefined ? null : x[f])), Number(r.n) + i])]);
}

async function update(conn, id, v) {
  await conn.query('UPDATE order_addons SET ? WHERE id = ?', [v, id]);
}

/** Betrag zu einer Menge; pauschale Preise zählen einmal */
const totalFor = (r) => (r.unit_amount_cents == null ? null : r.unit === 'flat' ? r.unit_amount_cents : Math.round(r.unit_amount_cents * r.quantity * r.units));

/** Person storniert: ihre Zusätze entfallen, Mengen „je Person“ sinken um eins */
async function personCancelled(conn, itemId, participantId) {
  for (const r of await list(itemId, conn)) {
    if (!['active', 'requested'].includes(r.status)) continue;
    if (r.participant_id === participantId) await update(conn, r.id, { status: 'cancelled' });
    else if (r.by_persons && !r.participant_id && r.quantity > 1) {
      const quantity = r.quantity - 1;
      await update(conn, r.id, { quantity, total_cents: totalFor({ ...r, quantity }) });
    }
  }
}

/** Andere Personenzahl oder Dauer: Zusätze, wie sie danach aussehen (nicht gespeichert). Der Preis je Einheit bleibt */
const adjusted = (rows, { persons = null, days = null, hours = null }) => rows.map((r) => {
  if (!['active', 'requested'].includes(r.status)) return r;
  const x = { ...r, quantity: r.by_persons && persons ? persons : r.quantity, units: r.unit === 'day' && days ? days : r.unit === 'hour' && hours ? hours : r.units };
  return x.quantity === r.quantity && x.units === r.units ? r : { ...x, total_cents: totalFor(x) };
});

/* ---------- Ausgabe ---------- */

/** Preiszeile wie die der Position (für Summen, Rechnung, Mails). person: Name dahinter */
function line(r, person = null) {
  const name = person ? `${r.label} (${person})` : r.label;
  const flat = r.unit === 'flat';
  const timed = r.unit === 'day' || r.unit === 'hour';
  return {
    id: r.id, kind: 'addon', participant_id: r.participant_id, label: flat && r.quantity > 1 ? `${r.quantity} × ${name}` : name,
    price_group_key: null, price_group_label: null, location_id: null, location_name: null, unit: r.unit || 'piece', quantity: timed ? r.units : 1, persons: r.quantity,
    unit_amount_cents: r.unit_amount_cents, total_cents: r.total_cents || 0, tax_rate: r.tax_rate == null ? config.defaultTaxRate : r.tax_rate,
  };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
/** Liste für Mails; was nicht fest dabei ist, mit Stand */
const html = (rows, lang) => `<p>${rows.map((r) => `${esc(quantityText(r))}${r.total_cents ? `: ${esc(money(r.total_cents, lang))}` : ''}${r.status === 'active' ? '' : ` (${esc(statusText(r, lang))})`}`).join('<br>')}</p>`;

const quantityText = (r) => (r.quantity > 1 ? `${r.quantity} × ` : '') + r.label;
const statusText = (r, lang) => i18n.t(lang, `addons.status.${r.status}`);
const money = (cents, lang) => i18n.money(cents, config.currency, lang);

/** Zusätze für die API (ohne stornierte) */
const toApi = (rows, lang) => rows.filter((r) => r.status !== 'cancelled').map((r) => ({
  id: r.id, product: r.product_id, name: r.label, quantity: r.quantity, participant_id: r.participant_id, status: r.status, status_text: statusText(r, lang),
  total: r.total_cents, total_text: r.total_cents == null ? null : money(r.total_cents, lang), tax_rate: r.tax_rate,
}));

/** Hinweis zu offenen Zusätzen (Liste aus toApi), null ohne */
const openNote = (list, lang) => ((list || []).some((r) => r.status === 'requested') ? i18n.t(lang, 'addons.open_note') : null);

module.exports = {
  STATUSES, NONE, setProvider, provider: on, isOn: () => !!on(), form, choose, fromJson, api, inLine, lock, check,
  list, active, sum, sumOf, sumSql, insert, update, totalFor, personCancelled, adjusted, line, quantityText, statusText, html, toApi, openNote, money,
};
