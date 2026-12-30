// Raumbuchungen (room_bookings): angefragt (kind request) oder direkt gebucht (kind booking, siehe booking.service).
// Bei einer Anfrage sagt das Team zu oder ab; erst die Zusage belegt den Raum (occupancy.service), bis dahin ist der Preis ein
// unverbindlicher Richtpreis. Jede ist eine Position eines Auftrags (Modul orders) mit derselben id: Kunde, Nummer, Link, Betrag
// und Zahlung stehen dort, find() liefert sie wie eigene Spalten mit (price_cents = Betrag, staff_note = interne Notiz).
const crypto = require('crypto');
const config = require('../../config');
const db = require('../../db/pool');
const { withTransaction } = require('../../db/pool');
const events = require('../../lib/events');
const i18n = require('../../lib/i18n');
const mailer = require('../../lib/mailer');
const span = require('../../lib/span');
const locations = require('../locations/locations.service');
const dimensions = require('../locations/dimensions');
const rooms = require('./rooms.service');
const rules = require('./rules');
const { withRooms } = require('./lock');
const prices = require('./prices');
const { parseMoney, moneyInput } = require('./price');
const orders = require('../orders/orders.repository');
const flow = require('../orders/flow');
const addons = require('../orders/addons');
const roomAddons = require('./room-addons');
const sections = require('../orders/sections');
const modules = require('../../lib/modules');
const countries = require('../../lib/countries');
const { text, int } = require('../../lib/input');
const { HttpError, ValidationError } = require('../../lib/errors');

const STATUSES = { requested: 'Angefragt', pending: 'Wartet auf Zahlung', confirmed: 'Zugesagt', declined: 'Abgesagt', cancelled: 'Storniert', expired: 'Verfallen (nicht bezahlt)' };
/** Direkt Gebuchtes hat niemand zugesagt */
const statusText = (r) => (r.kind === 'booking' && r.status === 'confirmed' ? 'Gebucht' : STATUSES[r.status] || r.status);

/* ---------- Was angefragt werden kann ---------- */

/** Freigegebene Räume und aktive Kombinationen; all: auch die anderen (für bestehende Anfragen) */
async function targets(lang = i18n.MAIN, { all = false } = {}) {
  const [tree, [open], combos, ruleSet] = await Promise.all([locations.loadTree(lang), db.query('SELECT * FROM bookable_rooms'), rooms.combinations({ withReach: false }), rules.load()]);
  const priceSet = await prices.load(lang);
  const names = await rooms.tr.forLang(combos.map((c) => c.id), lang);
  const released = new Set(open.filter((r) => r.is_active).map((r) => r.location_id));
  const row = (n) => tree.byId.get(n.id) || n;
  const site = (n) => { const root = locations.rootOf(row(n)); return root.id === n.id ? null : root.name; };

  const single = tree.flat.filter((n) => !n.is_online && (all || (n.is_active && released.has(n.id)))).map((n) => ({
    id: n.id, kind: 'room', name: n.name, site: site(n), capacity: n.capacity, dimensions: n.dimensions, ids: [n.id], rooms: [], pricing: priceSet.forLocation(n),
    available: !!(n.is_active && released.has(n.id)), rules: ruleSet.forLocation(n),
  }));
  const groups = combos.filter((c) => all || (c.is_active && c.rooms.every((n) => n.is_active))).map((c) => ({
    id: c.id, kind: 'combination', name: (names[c.id] && names[c.id].name) || c.name, site: site(c.rooms[0]), capacity: c.capacity, dimensions: dimensions.sum(c.rooms.map((n) => row(n).dimensions)),
    ids: c.rooms.map((n) => n.id), rooms: c.rooms.map((n) => row(n).name), pricing: priceSet.forCombination(c.id), available: !!c.is_active && c.rooms.every((n) => n.is_active),
    rules: ruleSet.forCombination(c.id, c.rooms.map(row)),
  }));
  return [...single, ...groups];
}

async function targetOr404(id, lang) {
  const t = (await targets(lang)).find((x) => x.id === id);
  if (!t) throw new HttpError(404, 'Raum nicht gefunden');
  return t;
}

const money = (cents, lang = i18n.MAIN) => i18n.money(cents, config.currency, lang);

/** '€ 500 pro Tag · € 80 pro Stunde', 'ab € 80 pro Stunde' oder 'Preis auf Anfrage' */
const priceText = (t, lang) => prices.summary(t.pricing, lang, { publicOnly: true }) || i18n.t(lang, 'form.on_request');

/** Preis eines Raums für einen Zeitraum (prices.quote) als Spalten der Buchung */
const quoted = (q) => ({ price_cents: q.cents, tax_rate: q.tax_rate, price_group_key: q.group && q.group.key, price_group_label: q.group && q.group.label, price_lines: q.lines });

/* ---------- Eingaben ---------- */

const LIMITS = { first_name: 100, last_name: 100, company: 200, email: 255, phone: 50, street: 200, postal_code: 20, city: 100, vat_id: 30, message: 5000, staff_note: 5000 };
const ADDRESS = ['street', 'postal_code', 'city'];

/** Zeitraum und Personen lesen → { v, errors }. admin: Vergangenes erlaubt */
function readSpan(body, { lang = i18n.MAIN, admin = false } = {}) {
  const { v, errors } = span.read(body, { lang, admin });
  const n = int(body.persons, { min: 1, max: 1000000 });
  if (n.error) errors.persons = i18n.t(lang, 'booking.err.quantity_int');
  v.persons = n.value;
  return { v, errors };
}

/** Formular lesen. admin: E-Mail und Datenschutz nicht nötig, Vergangenes erlaubt; address: Rechnungsadresse ist Pflicht */
function read(body, { lang, admin = false, privacy = null, address = false }) {
  const T = (key, vars) => i18n.t(lang, key, vars);
  const { v, errors } = readSpan(body, { lang, admin });
  for (const f of ['first_name', 'last_name', 'company', 'email', 'phone', ...ADDRESS, 'vat_id', 'message', ...(admin ? ['staff_note'] : [])]) {
    v[f] = text(body[f]);
    if (v[f] && v[f].length > LIMITS[f]) errors[f] = T('booking.err.max_chars', { max: LIMITS[f] });
  }
  if (!v.first_name) errors.first_name = T('booking.err.first_name');
  if (!v.last_name) errors.last_name = T('booking.err.last_name');
  if (!v.email && !admin) errors.email = T('booking.err.email');
  else if (v.email && !mailer.isAddress(v.email)) errors.email = T('booking.err.email_invalid');
  v.country = text(body.country) ? text(body.country).toUpperCase() : null;
  if (v.country && !countries.isCountry(v.country)) errors.country = T('booking.err.country');
  if (address) for (const f of ADDRESS) if (!v[f]) errors[f] = T(`booking.err.${f}`);
  if (privacy && body.privacy !== '1') errors.privacy = T('booking.err.privacy');
  return { v, errors };
}

// Spalten von room_bookings; alles andere gehört zum Auftrag
const OWN = ['kind', 'status', 'location_id', 'combination_id', 'first_date', 'start_time', 'last_date', 'end_time', 'persons', 'payment_options', 'tax_rate', 'price_group_key', 'price_group_label', 'hold_until', 'reply', 'decided_at'];
const pick = (v, keys) => Object.fromEntries(keys.filter((k) => v[k] !== undefined).map((k) => [k, v[k]]));

const refs = (t) => ({ location_id: t.kind === 'room' ? t.id : null, combination_id: t.kind === 'combination' ? t.id : null });

/** Raum samt Zusätzen; ohne Preis des Raums offen */
const withExtra = (cents, rows) => (cents == null ? null : cents + addons.sumOf(rows));

/**
 * Auftrag, Position und Raumbuchung anlegen, in der Transaktion conn. extra: Zusätze (Zeilen aus addons.choose). t: Raum bzw. Kombination
 * orderId: in diesen Auftrag statt in einen neuen (Warenkorb) → { id, token, number }
 */
async function insert(conn, t, v, { lang, source, user = null, id = crypto.randomUUID(), extra = [], orderId = null }) {
  const token = crypto.randomBytes(32).toString('base64url');
  const number = orderId ? null : await orders.newNumber(conn);
  if (!orderId) await orders.create(conn, id, { ...v, access_token: token, number, currency: config.currency, lang, source, internal_note: v.staff_note });
  await orders.addItem(conn, { id, order_id: orderId || id, kind: 'room', label: t.name, total_cents: withExtra(v.price_cents, extra), access_token: orderId ? token : null });
  await conn.query('INSERT INTO room_bookings SET ?', [{ id, ...pick(v, OWN), ...refs(t) }]);
  if (v.price_lines) await prices.saveLines(conn, id, v.price_lines);
  await addons.insert(conn, id, extra);
  if (user) await conn.query('UPDATE orders SET updated_by_user_id = ? WHERE id = ?', [user.id, id]);
  return { id, token, number };
}

/** Angaben ändern; jede landet dort, wo sie hingehört. from: nur bei diesem Stand → false, wenn er inzwischen anders ist */
async function update(conn, id, v, userId, from = null) {
  const own = { ...pick(v, OWN), updated_at: new Date() };
  const [r] = await conn.query(`UPDATE room_bookings SET ? WHERE id = ?${from ? ' AND status IN (?)' : ''}`, from ? [own, id, from] : [own, id]);
  if (!r.affectedRows) return false;
  if ('price_cents' in v) await orders.setItemTotal(conn, id, withExtra(v.price_cents, await addons.list(id, conn)));
  if (v.price_lines) await prices.saveLines(conn, id, v.price_lines);
  const o = { ...pick(v, orders.FIELDS), ...('staff_note' in v ? { internal_note: v.staff_note } : {}) };
  await orders.update(conn, await orders.orderIdOf(conn, id), o, userId);
  return true;
}

/** Wie abgerechnet wird: Spalten des Auftrags zu einer Zusage. options: external | invoice | online | both */
const paymentState = (options, cents) => ({
  payment_method: options === 'external' ? 'external' : options === 'online' ? 'online' : 'invoice',
  payment_status: options !== 'external' && cents > 0 ? 'open' : 'none',
});

/** Datenschutz-Adresse wie bei den Buchungen */
const privacyUrl = async (lang) => (await require('../site-content/site-content.service').linkUrl('privacy', lang)) || config.booking.privacyUrl;

/** Öffentliche Anfrage → { id, token, number } */
async function create(targetId, body, { lang, source, json = null, cart = false }) {
  lang = i18n.pick(lang);
  const t = await targetOr404(targetId, lang);
  if (text(body.bk_hp)) throw new ValidationError({ request: i18n.t(lang, 'booking.err.rejected') }); // Falle für Bots
  const privacy = await privacyUrl(lang);
  const { v, errors } = read(body, { lang, privacy });
  const spanOk = !errors.first_date && !errors.last_date && !errors.start_time && !errors.end_time;
  const quote = spanOk ? prices.quote(t.pricing, v, { group: text(body.price_group), lang }) : null;
  const picked = quote ? roomAddons.choose(await roomAddons.offer(t, v, { lang }), body, json, { persons: v.persons, group: quote.group && quote.group.key }) : addons.NONE;
  Object.assign(errors, picked.errors);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const r = await withTransaction((conn) => insert(conn, t, {
    ...v, kind: 'request', status: 'requested', ...quoted(quote), privacy_accepted_at: privacy ? new Date() : null,
    payment_options: rules.usablePayment(t.rules.payment_options), payment_method: 'external',
  }, { lang, source, extra: picked.rows }));
  await events.emit('room.requested', { id: r.id, source, ...(cart ? { cart: true } : {}) });
  return r;
}

/* ---------- Laden ---------- */

const COLS = `r.*, oi.order_id, oi.total_cents AS stored_cents, oi.total_cents - ${addons.sumSql('oi')} AS price_cents, ${addons.sumSql('oi')} AS addons_cents, ${orders.FIELDS.map((f) => `od.${f}`).join(', ')}, ${orders.ITEM_COLS}, od.internal_note AS staff_note, DATE_FORMAT(r.first_date, '%Y-%m-%d') AS first_date, DATE_FORMAT(r.last_date, '%Y-%m-%d') AS last_date,
  TIME_FORMAT(r.start_time, '%H:%i') AS start_time, TIME_FORMAT(r.end_time, '%H:%i') AS end_time, u.name AS updated_by_name`;

const spanText = span.text;

/** Raumbuchungen mit Raum. Filter: id (auch Liste), token, status (Liste), from/to (berührt den Zeitraum) */
async function find({ id = null, token = null, status = null, from = null, to = null, lang = i18n.MAIN, conn = db } = {}) {
  const where = [];
  const params = [];
  if (id) { where.push('r.id IN (?)'); params.push([].concat(id)); }
  if (token) { where.push(orders.TOKEN_WHERE); params.push(token, token); }
  if (status) { where.push('r.status IN (?)'); params.push(status); }
  if (from) { where.push('r.last_date >= ?'); params.push(from); }
  if (to) { where.push('r.first_date <= ?'); params.push(to); }
  const [rows] = await conn.query(
    `SELECT ${COLS} FROM room_bookings r ${orders.join('r')} LEFT JOIN users u ON u.id = od.updated_by_user_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.created_at DESC`, params);
  if (!rows.length) return [];
  const byId = new Map((await targets(lang, { all: true })).map((t) => [t.id, t]));
  return rows.map((r) => ({ ...r, price_cents: r.price_cents == null ? null : Number(r.price_cents), addons_cents: Number(r.addons_cents), total_cents: r.stored_cents == null ? null : Number(r.stored_cents), tax_rate: r.tax_rate == null ? null : Number(r.tax_rate), target: byId.get(r.location_id || r.combination_id), when: spanText(r, lang) }));
}

async function getOr404(id) {
  const [r] = await find({ id });
  if (!r) throw new HttpError(404, 'Raumbuchung nicht gefunden');
  return r;
}

async function byToken(token, lang = null) {
  const hit = /^[A-Za-z0-9_-]{43}$/.test(token) ? (await find({ token }))[0] : null;
  if (!hit) throw new HttpError(404, 'Anfrage nicht gefunden');
  const use = i18n.pick(lang || hit.lang);
  return { ...(use === i18n.MAIN ? hit : (await find({ token, lang: use }))[0]), useLang: use };
}

async function counts() {
  const [rows] = await db.query('SELECT status, COUNT(*) AS n FROM room_bookings GROUP BY status');
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
}

/** Andere offene Anfragen, die sich mit dieser überschneiden. open: offene Anfragen des Zeitraums, falls schon geladen */
async function rivals(r, { tree = null, open = null } = {}) {
  const { byId } = tree || await locations.loadTree();
  const family = (ids) => new Set(ids.flatMap((id) => { const n = byId.get(id); return n ? [id, ...locations.descendantIds(n)] : [id]; }));
  const mine = family(r.target.ids);
  const from = (x) => `${x.first_date} ${x.start_time || '00:00'}`;
  const until = (x) => `${x.last_date} ${x.end_time || '24:00'}`;
  return (open || await find({ status: ['requested'], from: r.first_date, to: r.last_date }))
    .filter((x) => x.id !== r.id && from(x) < until(r) && from(r) < until(x) && [...family(x.target.ids)].some((id) => mine.has(id)));
}

/* ---------- Verwaltung ---------- */

const toForm = (r) => ({
  target: r.location_id || r.combination_id, first_date: r.first_date, start_time: r.start_time || '', last_date: r.last_date, end_time: r.end_time || '',
  persons: r.persons == null ? '' : String(r.persons), first_name: r.first_name, last_name: r.last_name, company: r.company || '', email: r.email || '', phone: r.phone || '',
  street: r.street || '', postal_code: r.postal_code || '', city: r.city || '', country: r.country || '', vat_id: r.vat_id || '',
  message: r.message || '', staff_note: r.staff_note || '', price: moneyInput(r.price_cents),
  payment_options: r.payment_options, tax_rate: r.tax_rate == null ? '' : String(r.tax_rate).replace('.', ','), price_group: r.price_group_key || '',
});

/** Zahlungsarten zur Auswahl durch das Team: online nur mit eingerichtetem Anbieter (oder wenn schon gewählt) */
const paymentOptions = (current = null) => Object.entries(rules.PAYMENTS).filter(([k]) => k === current || rules.usablePayment(k) === k).map(([value, label]) => ({ value, label }));

/** Was für eine Zusage mit dieser Abrechnung noch fehlt → Text oder null */
function billingProblem(v, options, cents) {
  if (options === 'external' || !(cents > 0) || !modules.isEnabled('invoices')) return null;
  return ADDRESS.every((f) => v[f]) ? null : 'Für die Rechnung fehlt die Adresse (Straße, PLZ, Ort).';
}

/** Ereignis für Rechnungen. „Nur online“: erst mit der Zahlung (booking.service), sonst mit der Zusage */
async function emitFixed(r, { notify, userId }) {
  if (r.payment_options === 'online' && r.total_cents > 0 && r.payment_status !== 'paid') return;
  await events.emit('order.confirmed', { id: r.order_id, itemId: r.id, notify, userId });
}

// Ändert sich davon etwas, stimmt eine schon ausgestellte Rechnung nicht mehr
const INVOICED = ['price_cents', 'tax_rate', 'location_id', 'combination_id', 'first_date', 'start_time', 'last_date', 'end_time', 'first_name', 'last_name', 'company', ...ADDRESS, 'country', 'vat_id', 'email'];

/** Frei vereinbarter Preis: ohne Preisgruppe, auf der Rechnung eine Zeile */
const agreed = (t, cents, tax = null) => ({ price_cents: cents, tax_rate: tax == null ? (t ? prices.defaultTax(t.pricing) : null) : tax, price_group_key: null, price_group_label: null, price_lines: [] });

/** Vom Team anlegen (id null) oder ändern. Preis leer = beim Anlegen Richtpreis, beim Ändern „auf Anfrage“ */
async function save(id, body, user) {
  const old = id ? await getOr404(id) : null;
  if (old && !['requested', 'confirmed'].includes(old.status)) throw new ValidationError({ request: 'Nur offene und zugesagte Anfragen lassen sich ändern.' });
  const { v, errors } = read(body, { lang: i18n.MAIN, admin: true });
  const t = (await targets(i18n.MAIN, { all: true })).find((x) => x.id === String(body.target || ''));
  if (!t || (!t.available && !(old && t.id === (old.location_id || old.combination_id)))) errors.target = 'Bitte einen Raum oder eine Kombination wählen.';
  const price = parseMoney(body.price);
  if (price === undefined) errors.price = 'Bitte einen Betrag wie 480,00 angeben.';
  let tax = null;
  if (text(body.tax_rate)) {
    const rate = require('../pricing/pricing.service').parseRate(body.tax_rate);
    if (rate.error) errors.tax_rate = rate.error;
    tax = rate.value;
  }
  // Ohne Angabe gilt, was für den Raum eingestellt ist
  const options = old && flow.isManaged(old) ? old.payment_options : rules.PAYMENTS[body.payment_options] ? body.payment_options : t ? rules.usablePayment(t.rules.payment_options) : 'external';
  // Preis aus der Preisliste (neu ohne Eingabe oder „neu berechnen“), unverändert oder frei vereinbart
  const fresh = !old ? price == null : body.recalc === '1';
  const group = text(body.price_group) || null;
  const q = t && v.first_date && v.last_date ? prices.quote(t.pricing, v, { group, internal: true, lang: old ? i18n.pick(old.lang) : i18n.MAIN }) : null;
  if (fresh && q && group && !(q.group && q.group.key === group)) errors.price_group = 'Diese Preisgruppe hat für Raum und Zeitraum keinen Preis.';
  if (fresh && old && q && q.cents == null && !errors.price_group) errors.price = q.needsPersons ? 'Für den Preis fehlt die Personenzahl.' : 'Die Preisliste hat für Raum und Zeitraum keinen Preis.';
  let priced;
  if (fresh && q) priced = quoted(q);
  else {
    const same = old && price === old.price_cents && (tax == null ? null : tax) === old.tax_rate && t && t.id === (old.location_id || old.combination_id) && ['first_date', 'start_time', 'last_date', 'end_time', 'persons'].every((f) => v[f] === old[f]);
    priced = same ? { price_cents: price, tax_rate: old.tax_rate } : agreed(t, price, tax);
  }
  const cents = priced.price_cents;
  // Zusätze ziehen mit: andere Dauer oder Personenzahl. Rechnung und Zahlung gelten für Raum und Zusätze zusammen
  const extra = old ? await addons.list(id) : [];
  const spanOk = v.first_date && v.last_date;
  const adjusted = spanOk ? roomAddons.adjust(extra, v) : extra;
  const total = withExtra(cents, adjusted);
  const fixed = old ? old.status === 'confirmed' : body.confirm === '1';
  const problem = fixed ? billingProblem(v, options, total) : null;
  if (problem) errors.street = problem;
  if (old && old.status === 'confirmed' && ['paid', 'refunded'].includes(old.payment_status)) {
    if (total !== old.total_cents) errors.price = 'Schon bezahlt: Der Preis lässt sich nicht mehr ändern.';
    if (options !== old.payment_options) errors.payment_options = 'Schon bezahlt: Die Abrechnung lässt sich nicht mehr ändern.';
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const row = { ...v, ...refs(t), price_cents: cents, payment_options: options, ...priced };
  if (!old) {
    const r = await withTransaction((conn) => insert(conn, t, { ...row, kind: 'request', status: 'requested', payment_method: 'external' }, { lang: i18n.MAIN, source: 'admin', user }));
    await events.emit('room.requested', { id: r.id, source: 'admin' });
    return r.id;
  }
  await saveChanges(old, t, row, user, { before: extra, after: adjusted, force: body.force_addons === '1' });
  return id;
}

/** Änderung speichern; bei Zugesagtem Zahlung und Rechnung nachziehen */
async function saveChanges(old, t, row, user, { before, after, force }) {
  const managed = flow.isManaged(old); // Zahlung und Rechnung führt der Auftrag
  let opened = false;
  const fixed = old.status === 'confirmed';
  const settled = ['paid', 'refunded'].includes(old.payment_status);
  const total = withExtra(row.price_cents, after);
  const changed = total !== old.total_cents || INVOICED.some((k) => (row[k] == null ? null : row[k]) !== (old[k] == null ? null : old[k]));
  const billing = row.payment_options !== old.payment_options;
  const pay = fixed && !settled && !managed ? paymentState(row.payment_options, total) : {};
  // Schon gewählte Online-Zahlung bei „Online oder Rechnung“ bleibt
  if (pay.payment_method === 'invoice' && row.payment_options === 'both' && old.payment_method === 'online') delete pay.payment_method;
  await addons.inLine(fixed ? after : [], () => withRooms([...old.target.ids, ...t.ids], async (conn) => {
    if (fixed) await addons.lock(conn, after);
    if (fixed && ['first_date', 'start_time', 'last_date', 'end_time', 'persons'].some((k) => row[k] !== old[k])) await roomAddons.claim(conn, { ...row, id: old.id, target: t }, after, { force });
    const orderBefore = managed ? await orders.findById(old.order_id, conn) : null;
    await roomAddons.saveAdjusted(conn, before, after);
    if (!await update(conn, old.id, { ...row, ...pay }, user.id, [old.status])) throw new ValidationError({ request: 'Der Status hat sich inzwischen geändert. Bitte neu ansehen.' });
    await conn.query('UPDATE order_items SET label = ? WHERE id = ?', [t.name, old.id]);
    if (managed) ({ opened } = await flow.settle(conn, orderBefore, { user, always: fixed && changed }));
    else if (fixed && (changed || billing)) {
      const order = await orders.findById(old.order_id, conn);
      await sections.onReduce(conn, order, { oldTotal: old.total_cents || 0, newTotal: row.payment_options === 'external' ? 0 : total || 0, refund: 0, user });
    }
  }));
  if (!fixed || !(changed || billing)) return;
  await events.emit('order.changed', { id: old.order_id, itemId: old.id, notify: false, userId: user.id });
  // Jetzt erst ein Betrag bzw. eine Rechnung: wie bei einer Zusage
  if (opened) await events.emit('order.confirmed', { id: old.order_id, itemId: old.id, notify: false, userId: user.id });
  if (!settled && old.payment_status === 'none' && pay.payment_status === 'open') await emitFixed(await getOr404(old.id), { notify: false, userId: user.id });
}

// Übergänge: Aktion → [von, nach]
const ACTIONS = { confirm: [['requested', 'pending', 'expired'], 'confirmed'], decline: [['requested'], 'declined'], cancel: [['pending', 'confirmed'], 'cancelled'] };

/** Zusagen, absagen, stornieren. body: { price, payment_options (nur confirm), reply, notify, Felder von Rechnung und Zahlung (nur cancel) } */
async function decide(id, action, body, user) {
  const [from, to] = ACTIONS[action];
  const old = await getOr404(id);
  if (flow.isManaged(old)) return decideManaged(old, action, body, user);
  const reply = text(body.reply);
  const errors = {};
  if (reply && reply.length > 5000) errors.reply = 'Höchstens 5000 Zeichen.';
  const price = action === 'confirm' ? parseMoney(body.price) : null;
  if (price === undefined) errors.price = 'Bitte einen Betrag wie 480,00 angeben oder leer lassen.';
  const set = { status: to, reply, decided_at: new Date(), hold_until: null };
  const extra = action === 'confirm' ? await addons.active(id) : [];
  const total = withExtra(price == null ? null : price, extra);
  if (action === 'confirm') {
    set.payment_options = rules.PAYMENTS[body.payment_options] ? body.payment_options : old.payment_options;
    // Bleibt der Preis, bleiben auch seine Zeilen; Anfragen von früher haben noch keinen Steuersatz
    if (price === old.price_cents && (old.tax_rate != null || (await prices.linesOf(id)).length)) set.price_cents = price;
    else Object.assign(set, agreed(old.target, price, old.tax_rate));
    Object.assign(set, paymentState(set.payment_options, total));
    const problem = billingProblem(old, set.payment_options, total);
    if (problem) errors.payment_options = `${problem} Bitte zuerst unter „Bearbeiten“ ergänzen oder „Abrechnung außerhalb“ wählen.`;
    if (set.payment_options === 'online' && rules.usablePayment('online') !== 'online') errors.payment_options = 'Es ist kein Zahlungsanbieter eingerichtet.';
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const notify = body.notify === '1';
  if (action === 'cancel') await cancelIn(old, set, body, user, 'admin');
  else {
    await addons.inLine(extra, () => withRooms(old.target.ids, async (conn) => {
      await addons.lock(conn, extra);
      if (action === 'confirm') await roomAddons.claim(conn, old, extra, { force: body.force_addons === '1' });
      if (!await update(conn, id, set, user.id, from)) throw stale();
    }));
  }
  await events.emit('room.decided', { id, status: to, notify, userId: user.id });
  if (action === 'confirm') await emitFixed(await getOr404(id), { notify, userId: user.id });
  if (action === 'cancel') await events.emit('order.cancelled', { id: old.order_id, itemId: id, notify, userId: user.id });
}

/** In einem Auftrag mit gemeinsamer Zahlung: einzeln stornieren geht, zugesagt wird dort alles zusammen */
async function decideManaged(old, action, body, user) {
  if (action !== 'cancel') throw new ValidationError({ request: `Dieser Raum gehört zum Auftrag ${old.number} mit gemeinsamer Zahlung. Bitte dort bestätigen.` });
  const reply = text(body.reply);
  if (reply && reply.length > 5000) throw new ValidationError({ reply: 'Höchstens 5000 Zeichen.' });
  await flow.cancel(old.order_id, old.id, { user, body, reply, notify: body.notify === '1' });
}

const stale = () => new ValidationError({ request: 'Der Status hat sich inzwischen geändert. Bitte neu ansehen.' });

/** Stornieren samt Rechnung und Online-Zahlung. by: admin | booker (selbst, user null: ohne Gebühr, alles wird erstattet) */
async function cancelIn(old, set, body, user, by) {
  const v = { ...set, ...(old.payment_status === 'open' ? { payment_status: 'none' } : {}) };
  await withTransaction(async (conn) => {
    if (!await update(conn, old.id, v, user ? user.id : null, by === 'admin' ? ACTIONS.cancel[0] : ['requested', 'confirmed'])) throw stale();
    await sections.onCancel(conn, await orders.findById(old.order_id, conn), body || {}, user, { by });
  });
}

/** Eben vom Team angelegte Anfrage gleich zusagen; der Preis bleibt der gespeicherte */
async function confirmNew(id, body, user) {
  const r = await getOr404(id);
  await decide(id, 'confirm', { price: moneyInput(r.price_cents), payment_options: r.payment_options, notify: body.notify }, user);
}

/* ---------- API ---------- */

const scalar = (v) => (v == null || typeof v === 'object' ? '' : String(v));

/** JSON in die Felder des Formulars übersetzen, damit dieselben Prüfungen gelten */
function bodyFromJson(raw) {
  const json = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const who = json.requester && typeof json.requester === 'object' ? json.requester : {};
  const body = { bk_hp: scalar(json.website), privacy: json.privacy_accepted === true ? '1' : '', terms: json.terms_accepted === true ? '1' : '', payment: scalar(json.payment) };
  for (const f of ['first_date', 'start_time', 'last_date', 'end_time', 'persons', 'message', 'price_group']) body[f] = scalar(json[f]);
  for (const f of ['first_name', 'last_name', 'company', 'email', 'phone', 'street', 'postal_code', 'city', 'country', 'vat_id']) body[f] = scalar(who[f]);
  return { body, lang: json.lang, json };
}

/** Seite einer Anfrage: eigenes Frontend (ROOM_REQUEST_PAGE_URL) oder diese App */
const pageUrl = (token) => (config.roomRequestPageUrl ? config.roomRequestPageUrl.replace('{token}', encodeURIComponent(token)) : `${config.publicUrl}/raumanfrage/${token}`);

/** Betrag je Tag bzw. Stunde, wenn die Preisliste so einfach ist, sonst null (dann zählen die Preiszeilen) */
function plainPrice(t, unit) {
  const rows = t.pricing.rows.filter((r) => r.is_public);
  const hits = rows.filter((r) => r.unit === unit);
  return hits.length === 1 && new Set(rows.map((r) => r.price_group_id)).size === 1 ? hits[0].amount_cents : null;
}

const targetToApi = (t, lang) => ({
  id: t.id, kind: t.kind, name: t.name, site: t.site, capacity: t.capacity, rooms: t.rooms, location_ids: t.ids,
  price: { currency: config.currency, day_cents: plainPrice(t, 'day'), hour_cents: plainPrice(t, 'hour'), text: priceText(t, lang) },
  mode: rules.isDirect(t) ? 'direct' : 'request', mode_text: i18n.t(lang, `room.mode.${rules.isDirect(t) ? 'direct' : 'request'}`),
});

const priceLine = (r, lang) => (r.price_cents == null ? i18n.t(lang, 'room.on_request') : money(r.price_cents, lang));

/** Raum und Zusätze zusammen */
const totalLine = (r, lang) => priceLine({ price_cents: r.total_cents }, lang);

const toApi = (r, lang) => ({
  number: r.number, kind: r.kind, lang: i18n.pick(r.lang), status: r.status, status_text: i18n.t(lang, `room.status.${r.status}`), room: { id: r.target.id, kind: r.target.kind, name: r.target.name },
  first_date: r.first_date, start_time: r.start_time, last_date: r.last_date, end_time: r.end_time, when_text: r.when, persons: r.persons,
  requester: { first_name: r.first_name, last_name: r.last_name, company: r.company, email: r.email, phone: r.phone, street: r.street, postal_code: r.postal_code, city: r.city, country: r.country, vat_id: r.vat_id }, message: r.message, reply: r.reply,
  price: { cents: r.price_cents, currency: r.currency, text: priceLine(r, lang), group: r.price_group_label, final: r.kind === 'booking' || r.status === 'confirmed' },
  // Raum und Zusätze zusammen; price ist der Raum allein
  total: { cents: r.total_cents, currency: r.currency, text: totalLine(r, lang), addons_cents: r.addons_cents }, note: i18n.t(lang, `room.note.${r.status}`), page_url: pageUrl(r.access_token),
});

module.exports = {
  bodyFromJson, STATUSES, ADDRESS, statusText, read, insert, update, cancelIn, emitFixed, paymentOptions, targets, targetOr404, billingProblem, priceText, priceLine, totalLine, privacyUrl, readSpan, create, confirmNew, quoted, find, getOr404, byToken, counts, rivals, toForm, save, decide, spanText, pageUrl, targetToApi, toApi, sizeText: dimensions.text, money, moneyInput,
};
