// Produkte als Zusätze zu einer Position (orders/addons.js): was angeboten wird, was es kostet, ob genug da ist.
const config = require('../../config');
const i18n = require('../../lib/i18n');
const modules = require('../../lib/modules');
const noteTr = require('../../lib/note-tr');
const time = require('../../lib/time');
const { text } = require('../../lib/input');
const { toPlainText } = require('../../lib/richtext');
const { ValidationError } = require('../../lib/errors');
const { totalFor } = require('../orders/addons');
const repo = require('./products.repository');
const offers = require('./offers');
const stock = require('./stock');
const { tr } = require('./products.service');

const PRICES = { table: 'product_prices', fk: 'product_id', settings: 'product_pricing' };
const isEnabled = () => modules.isEnabled('products');
const money = (cents, lang) => i18n.money(cents, config.currency, lang);

/* ---------- Preise ---------- */

/**
 * Preise je Produkt → { [id]: { free, options, defaultTax } }; options: je Preisgruppe der günstigste
 * [{ key, label, unit, amount, units, total (je Stück; null ohne Zeitraum), tax_rate, text }], nach Reihenfolge der Gruppen
 * price: Kontext aus pricing.calc oder null (noch kein Zeitraum)
 */
async function pricesFor(ids, price, { admin, lang }) {
  const out = Object.fromEntries(ids.map((id) => [id, { free: false, options: [], defaultTax: config.defaultTaxRate }]));
  if (!ids.length) return out;
  const pricingRepo = require('../pricing/pricing.repository');
  const pricing = require('../pricing/pricing.service');
  const calc = require('../pricing/pricing.calc');
  const [settings, rows, tree] = await Promise.all([pricingRepo.settingsFor(PRICES, ids), pricingRepo.rowsFor(PRICES, ids), pricing.loadTree(lang)]);
  const labels = await pricing.tr.forLang([...new Set(rows.map((r) => r.price_group_id))], lang);
  const units = pricing.unitLabelsFor({ type: 'product' }, lang);
  for (const id of ids) {
    const mode = settings[id] ? settings[id].mode : null;
    if (mode === 'free') out[id].free = true;
    if (mode !== 'prices') continue;
    const mine = rows.filter((r) => r.entity_id === id && (admin || r.is_public));
    if (mine.length) out[id].defaultTax = Number(mine[0].tax_rate);
    let hits;
    if (price) {
      const here = (r) => !r.location_id || (price.locationIds || []).some((l) => calc.within(tree, l, r.location_id));
      hits = calc.effective(mine.filter(here).map((r) => ({ ...r, location_id: null })), price, { publicOnly: !admin, tree, place: null });
    } else {
      const best = new Map();
      for (const r of mine) if (!best.has(r.price_group_id) || r.amount_cents < best.get(r.price_group_id).row.amount_cents) best.set(r.price_group_id, { row: r, quantity: null, total: null });
      hits = [...best.values()].sort((a, b) => a.row.group_sort - b.row.group_sort || a.row.group_label.localeCompare(b.row.group_label));
    }
    out[id].options = hits.map(({ row, quantity, total }) => ({
      key: row.group_slug, label: (labels[row.price_group_id] && labels[row.price_group_id].label) || row.group_label, unit: row.unit, amount: row.amount_cents,
      units: ['day', 'hour'].includes(row.unit) ? quantity : 1, total, tax_rate: Number(row.tax_rate), text: `${money(row.amount_cents, lang)} ${units[row.unit]}`,
    }));
  }
  return out;
}

/* ---------- Angebot ---------- */

/** Zahl der Personen, für die eine Auswahl „je Person“ ohne Namen gilt, bzw. was das Formular dafür zeigt */
const inputOf = (o, names) => {
  if (o.per === 'person' && !names) return o.required ? 'none' : 'number';
  if (o.counting === 'choice') return 'number';
  return o.required ? 'none' : 'checkbox';
};

/** context: siehe orders/addons.js; all: alle aktiven Produkte (Team). → { offers, amounts, names, priced } oder null */
async function form(context) {
  const { levels = [], price = null, periods = null, names = false, external = false, admin = false, all = false, except = null } = context;
  const lang = i18n.pick(context.lang);
  const rules = await offers.resolve(levels);
  const products = await repo.list({ active: true, ...(all ? {} : { ids: rules.map((r) => r.product_id) }) });
  if (!products.length) return null;
  const amounts = !external && modules.isEnabled('pricing');
  const [prices, taken, texts] = await Promise.all([
    amounts ? pricesFor(products.map((p) => p.id), price, { admin, lang }) : {},
    stock.used(products.filter((p) => p.stock != null), periods, { except }), tr.forLang(products.map((p) => p.id), lang),
  ]);
  const today = time.todayIn((price && price.timezone) || config.timezone);
  const list = [];
  for (const p of products) {
    const rule = rules.find((r) => r.product_id === p.id);
    const required = !all && rule.mode === 'required';
    const last = rule && rule.until_days != null && price && price.firstDate ? time.addDays(price.firstDate, -rule.until_days) : null;
    if (last && today > last && !admin && !required) continue;
    const t = tr.apply(p, texts[p.id]).values;
    const pr = prices[p.id] || { free: false, options: [], defaultTax: null };
    const several = pr.options.length > 1;
    const o = {
      id: p.id, name: t.name, text: t.text || null, image_id: p.image_file_id, group: p.group_label ? noteTr.pick(p.group_label, p.group_label_tr, lang).text : null,
      single: p.sell_single, kind: p.kind, counting: p.counting, max: p.max_quantity, per: rule && !all ? rule.per : 'booking', required, preselected: !all && rule.mode === 'preselected',
      request: p.booking_mode === 'request', left: p.stock == null || taken[p.id] === undefined ? null : Math.max(0, p.stock - taken[p.id]), bookable_until: last,
      free: pr.free, options: pr.options, defaultTax: pr.defaultTax,
      price_text: !amounts ? null : pr.free ? i18n.t(lang, 'form.free') : pr.options.length ? pr.options.map((x) => (several ? `${x.label}: ${x.text}` : x.text)).join(', ') : i18n.t(lang, 'form.on_request'),
    };
    o.on_request = o.request || (amounts && !pr.free && !pr.options.length);
    o.input = inputOf(o, names);
    list.push(o);
  }
  return list.length ? { offers: list, amounts, names, admin, lang, external, priced: amounts && list.some((o) => o.options.length && !o.request), view: 'products/_booking', participantView: 'products/_participant' } : null;
}

/** Eine Zeile für order_addons. group: Schlüssel der Preisgruppe der Buchung; hat das Produkt sie nicht, gilt seine erste */
function row(data, o, { quantity, group = null, participantId = null, byPersons = false }) {
  const opt = data.amounts && !o.free ? o.options.find((x) => x.key === group) || o.options[0] : null;
  const r = { product_id: o.id, participant_id: participantId, label: o.name, quantity, by_persons: byPersons ? 1 : 0, unit: null, units: 1, unit_amount_cents: null, total_cents: null, tax_rate: null };
  if (opt) Object.assign(r, { unit: opt.unit, units: opt.units, unit_amount_cents: opt.amount, tax_rate: opt.tax_rate, price_group_key: opt.key, price_group_label: o.options.length > 1 ? opt.label : null });
  else if (data.amounts && o.free) Object.assign(r, { unit: 'piece', unit_amount_cents: 0, tax_rate: o.defaultTax });
  r.total_cents = totalFor(r);
  const open = data.amounts && !o.free && !opt;
  r.status = open || (o.request && !data.admin) ? 'requested' : 'active';
  return r;
}

/* ---------- Auswahl ---------- */

const field = (o, index = null) => `${index == null ? '' : `p${index}_`}ad_${o.id}`;

/** participants: [{ index, id, group }] (nur mit Namen), quantity: Personen, group: Preisgruppe der Buchung → { rows, errors, sum } */
function choose(data, body, { participants = [], quantity = null, group = null } = {}) {
  const T = (key, vars) => i18n.t(data.lang, key, vars);
  const rows = [];
  const errors = {};
  const problem = (msg) => { errors.addons = errors.addons ? `${errors.addons} ${msg}` : msg; };
  const read = (o, name, person) => {
    const raw = text(body[name]);
    const n = raw == null ? 0 : Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > 100000) return problem(T('addons.err.quantity', { name: o.name }));
    const forAll = !person && o.per === 'person'; // je Person, aber ohne Namen: eine Menge für alle
    const add = (q, byPersons = false) => { if (q) rows.push(row(data, o, { quantity: q, byPersons, group: person ? person.group : group, participantId: person ? person.id : null })); };
    const needsCount = !person && ((forAll && (o.required || n > 0)) || (o.counting === 'persons' && !forAll && (o.required || n > 0)));
    if (needsCount && !quantity) { errors.persons = T('addons.err.persons', { name: o.name }); return undefined; }
    if (forAll) {
      if (o.required) return add(quantity, true);
      const max = o.counting === 'choice' ? (o.max ? o.max * quantity : Infinity) : quantity;
      if (n > max) return problem(T('addons.err.max', { name: o.name, max }));
      return add(n);
    }
    if (o.counting === 'persons') return add(o.required || n ? (person ? 1 : quantity) : 0, !person);
    if (o.counting === 'once') return add(o.required || n ? 1 : 0);
    if (o.max && n > o.max) return problem(T('addons.err.max', { name: o.name, max: o.max }));
    return add(o.required ? Math.max(1, n) : n);
  };
  for (const o of data.offers) {
    if (o.per === 'person' && data.names) participants.forEach((p) => read(o, field(o, p.index), p));
    else read(o, field(o), null);
    const n = rows.filter((r) => r.product_id === o.id).reduce((s, r) => s + r.quantity, 0);
    if (n && o.left != null && n > o.left && !data.admin) problem(soldOut(T, o.name, o.left));
  }
  if (body.ad_unknown) problem(T('addons.err.unavailable'));
  return { rows, errors, sum: rows.filter((r) => r.status === 'active').reduce((s, r) => s + (r.total_cents || 0), 0) };
}

const soldOut = (T, name, left) => T(left > 0 ? 'addons.err.left' : 'addons.err.sold_out', { name, n: left });

/** JSON: { addons: [{ product, quantity }], booker: { addons }, participants: [{ addons }] } */
function fromJson(json, body, data) {
  const ids = (list) => new Set(list.map((o) => o.id));
  const mine = ids(data.offers.filter((o) => o.per !== 'person' || !data.names));
  const personal = ids(data.offers.filter((o) => o.per === 'person' && data.names));
  const put = (list, allowed, index) => {
    if (!Array.isArray(list)) return;
    for (const x of list.slice(0, 500)) {
      const id = x && typeof x === 'object' ? String(x.product || '') : String(x || '');
      const q = x && typeof x === 'object' && x.quantity != null ? x.quantity : 1;
      if (Number(q) === 0) continue;
      if (!allowed.has(id)) body.ad_unknown = '1';
      else body[field({ id }, index)] = typeof q === 'object' ? '?' : String(q);
    }
  };
  put(json.addons, mine, null);
  if (!data.names) return;
  if (json.booker && typeof json.booker === 'object') put(json.booker.addons, personal, 'self');
  if (Array.isArray(json.participants)) json.participants.forEach((p, i) => put(p && p.addons, personal, i));
}

function api(data, lang) {
  return {
    label: i18n.t(lang, 'addons.label'),
    offers: data.offers.map((o) => ({
      product: o.id, name: o.name, text: o.text, text_plain: toPlainText(o.text) || null, image_url: o.image_id ? `${config.publicUrl}/files/${o.image_id}` : null, group: o.group, kind: o.kind,
      per: o.per, required: o.required, required_text: o.required ? i18n.t(lang, 'addons.included') : null, preselected: o.preselected,
      // checkbox: quantity 1 schicken; number: Menge; none: ist immer dabei, nichts zu wählen
      input: o.input, for_persons: o.counting === 'persons' || (o.per === 'person' && !data.names), max: o.per === 'person' && !data.names && o.counting !== 'choice' ? 1 : o.max,
      available: o.left, available_text: o.left > 0 ? i18n.t(lang, 'addons.left', { n: o.left }) : null, sold_out: o.left === 0, bookable_until: o.bookable_until,
      on_request: o.on_request, note: [o.on_request ? i18n.t(lang, 'addons.on_request') : null, o.left === 0 ? i18n.t(lang, 'addons.sold_out') : null].filter(Boolean).join(' ') || null,
      price_text: o.price_text, free: o.free,
      // total_cents: für ein Stück im gewählten Zeitraum; null, solange er fehlt
      prices: o.options.map((x) => ({ group: x.key, group_label: x.label, unit: x.unit, amount_cents: x.amount, units: x.units, total_cents: x.total, tax_rate: x.tax_rate, text: x.text })),
    })),
  };
}

/* ---------- Bestand ---------- */

/** Reicht der Bestand? rows: Zeilen dieser Position, sie selbst zählt bei den vergebenen nicht mit */
async function check(conn, { itemId, rows, periods, lang, message = null }) {
  const need = {};
  for (const r of rows) if (r.product_id) need[r.product_id] = (need[r.product_id] || 0) + r.quantity;
  const ids = Object.keys(need);
  if (!ids.length) return;
  const [products] = await conn.query('SELECT id, name, kind, stock FROM products WHERE id IN (?) AND stock IS NOT NULL', [ids]);
  const taken = await stock.used(products, periods, { conn, except: itemId });
  const T = (key, vars) => i18n.t(lang, key, vars);
  const say = message || ((name, n) => soldOut(T, name, n));
  const short = products.filter((p) => taken[p.id] !== undefined && taken[p.id] + need[p.id] > p.stock);
  if (short.length) throw new ValidationError({ addons: short.map((p) => say(rows.find((r) => r.product_id === p.id).label, Math.max(0, p.stock - taken[p.id]))).join(' ') });
}

module.exports = {
  isEnabled, form, row, choose, fromJson, api, check, lock: stock.lock, offersView: 'products/_offers', offersForm: offers.form, offersRead: offers.read, offersSave: repo.saveOffers,
};
