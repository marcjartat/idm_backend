const crypto = require('crypto');
const config = require('../../config');
const i18n = require('../../lib/i18n');
const modules = require('../../lib/modules');
const time = require('../../lib/time');
const { money } = require('../../lib/money');
const orders = require('../orders/orders.service');
const { text } = require('../../lib/input');
const { isAddress } = require('../../lib/mailer');
const { HttpError, ValidationError } = require('../../lib/errors');
const { withTransaction } = require('../../db/pool');
const { parseAmount } = require('../pricing/pricing.service');
const repo = require('./vouchers.repository');

/*
 * Gutscheine. Zwei Arten:
 *   value     Wertgutschein: Guthaben, wird beim Buchen wie eine Zahlung angerechnet (orders.voucher_cents),
 *             höchstens so viel wie zu zahlen ist. Das Restguthaben bleibt auf dem Code. Jede Änderung steht im
 *             Kontobuch (voucher_transactions). Storno: der Anteil kommt zurück auf den Gutschein, nicht aufs Konto.
 *   discount  Rabattcode: Prozent oder Betrag, als Rabattzeile (Preiszeile kind discount, je Steuersatz anteilig,
 *             senkt also auch die Umsatzsteuer). Bedingungen: Zeitraum, Anzahl gesamt und je E-Mail, Mindestbetrag,
 *             nur bestimmte Veranstaltungen bzw. Kategorien.
 * Ein Code je Auftrag. Bei Anfragen und Warteliste wird ein Wertgutschein erst mit der Bestätigung angerechnet.
 */

const KINDS = { value: 'Wertgutschein', discount: 'Rabattcode' };
const STATES = { active: 'einlösbar', not_yet: 'noch nicht gültig', expired: 'abgelaufen', used_up: 'aufgebraucht', blocked: 'gesperrt' };
const TX_TYPES = { issue: 'ausgestellt', redeem: 'eingelöst', release: 'zurückgebucht', adjust: 'Korrektur' };
const MAX_BATCH = 500;

const isEnabled = () => modules.isEnabled('vouchers');
const today = () => time.todayIn(config.timezone);

/* ---------- Codes ---------- */

// Ohne 0/O und 1/I, die sich leicht verwechseln
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const codeKey = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function randomCode() {
  let s = '';
  for (let i = 0; i < 8; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

async function uniqueCode(conn, taken) {
  for (let i = 0; i < 20; i++) {
    const c = randomCode();
    if (!taken.has(codeKey(c)) && !(await repo.keyExists(codeKey(c), conn))) return c;
  }
  throw new Error('Kein freier Code gefunden');
}

/* ---------- Zustand ---------- */

/** Zustand für die Verwaltung (uses: Aufträge mit dem Code, nur Rabattcode) */
function stateOf(v, uses = 0, day = today()) {
  if (v.blocked_at) return 'blocked';
  if (v.valid_until && v.valid_until < day) return 'expired';
  if (v.kind === 'value' && !(v.balance_cents > 0)) return 'used_up';
  if (v.kind === 'discount' && v.max_uses != null && uses >= v.max_uses) return 'used_up';
  if (v.valid_from && v.valid_from > day) return 'not_yet';
  return 'active';
}

/** Kurztext des Werts, z. B. „50,00 € (Rest 20,00 €)“ oder „−10 %“ */
function valueText(v, lang = i18n.MAIN) {
  if (v.kind === 'value') return v.balance_cents === v.initial_cents ? money(v.initial_cents, lang) : `${money(v.balance_cents, lang)} von ${money(v.initial_cents, lang)}`;
  return v.discount_percent != null ? `−${percentText(v.discount_percent, lang)} %` : `−${money(v.discount_cents, lang)}`;
}
const percentText = (p, lang = i18n.MAIN) => (lang === 'en' ? String(Number(p)) : String(Number(p)).replace('.', ','));

/* ---------- Einlösen (für Module, die etwas verkaufen) ---------- */

// Gegen Durchprobieren: Fehlversuche je Adresse begrenzen
const attempts = new Map();
const WINDOW_MS = 15 * 60000;
const MAX_FAILS = 30;
function tooMany(ip) {
  if (!ip) return false;
  const a = attempts.get(ip);
  return !!a && a.until > Date.now() && a.n >= MAX_FAILS;
}
function failed(ip) {
  if (!ip) return;
  const a = attempts.get(ip);
  if (!a || a.until < Date.now()) attempts.set(ip, { n: 1, until: Date.now() + WINDOW_MS });
  else a.n += 1;
  if (attempts.size > 10000) for (const [k, x] of attempts) if (x.until < Date.now()) attempts.delete(k);
}

/**
 * Code prüfen. → Gutschein (Zeile) oder ValidationError { voucher_code }.
 * ctx: { email, eventId (ohne: Einschränkung auf Veranstaltungen ungeprüft), total (Summe vor Rabatt; null = offen),
 *        lang, ip, conn (in der Transaktion: Zeile gesperrt) }
 */
async function check(code, { email = null, eventId = null, total = null, lang = i18n.MAIN, ip = null, conn = undefined } = {}) {
  const T = (key, vars) => i18n.t(lang, key, vars);
  const err = (key, vars) => new ValidationError({ voucher_code: T(key, vars) });
  if (!isEnabled()) throw err('voucher.err.disabled');
  if (tooMany(ip)) throw err('voucher.err.too_many');
  const key = codeKey(code);
  const v = key.length >= 4 && key.length <= 40 ? await repo.findByKey(key, conn, { lock: !!conn }) : null;
  if (!v) { failed(ip); throw err('voucher.err.invalid'); }
  const day = today();
  if (v.blocked_at) throw err('voucher.err.blocked');
  if (v.valid_from && v.valid_from > day) throw err('voucher.err.not_yet', { date: time.formatDate(v.valid_from, { lang }) });
  if (v.valid_until && v.valid_until < day) throw err('voucher.err.expired', { date: time.formatDate(v.valid_until, { lang }) });
  if (v.kind === 'value') {
    if (!(v.balance_cents > 0)) throw err('voucher.err.empty');
    return v;
  }
  const u = await repo.uses(v.id, { email, conn });
  if (v.max_uses != null && u.total >= v.max_uses) throw err('voucher.err.used_up');
  if (email && v.max_uses_per_email != null && u.byEmail >= v.max_uses_per_email) throw err('voucher.err.per_email');
  if (v.min_total_cents && total != null && total < v.min_total_cents) throw err('voucher.err.min_total', { amount: money(v.min_total_cents, lang) });
  if (eventId) {
    const s = await repo.scopes(v.id, conn);
    if (s.event.length || s.category.length) {
      const cats = s.category.length ? await repo.eventCategoryIds(eventId, conn) : [];
      if (!s.event.includes(eventId) && !cats.some((c) => s.category.includes(c))) throw err('voucher.err.scope');
    }
  }
  return v;
}

/** Rabatt eines Rabattcodes auf eine Summe (Cent, höchstens die Summe) */
function discountFor(v, total) {
  if (v.kind !== 'discount' || !(total > 0)) return 0;
  const d = v.discount_percent != null ? Math.round(total * Number(v.discount_percent) / 100) : v.discount_cents || 0;
  return Math.min(d, total);
}

const isDiscount = (it) => it.kind === 'discount';
const stripDiscount = (items) => items.filter((it) => !isDiscount(it));

/**
 * Positionen mit Rabattzeilen eines Rabattcodes (bisherige Rabattzeilen fallen weg). Je Steuersatz eine Zeile,
 * anteilig zum Betrag. Summe offen (Preis bei Bestätigung) oder Mindestbetrag nicht erreicht: ohne Rabatt.
 */
function applyDiscount(items, v, lang = i18n.MAIN, { ignoreMin = false } = {}) {
  const base = stripDiscount(items);
  if (!v || v.kind !== 'discount' || base.some((it) => it.total_cents == null)) return base;
  const total = base.reduce((s, it) => s + it.total_cents, 0);
  if (!ignoreMin && v.min_total_cents && total < v.min_total_cents) return base;
  const d = discountFor(v, total);
  if (!d) return base;
  const byRate = new Map();
  for (const it of base) if (it.total_cents) byRate.set(it.tax_rate == null ? null : Number(it.tax_rate), (byRate.get(it.tax_rate == null ? null : Number(it.tax_rate)) || 0) + it.total_cents);
  const rates = [...byRate.entries()].filter(([, g]) => g > 0).sort((a, b) => b[1] - a[1]);
  const label = v.discount_percent != null
    ? i18n.t(lang, 'voucher.item.discount_percent', { code: v.code, percent: percentText(v.discount_percent, lang) })
    : i18n.t(lang, 'voucher.item.discount', { code: v.code });
  let rest = d;
  const out = rates.map(([rate, gross], i) => {
    const part = i === rates.length - 1 ? rest : Math.round(d * gross / total);
    rest -= part;
    return {
      id: crypto.randomUUID(), kind: 'discount', participant_id: null, label: label.slice(0, 255), unit: 'flat', quantity: 1, persons: 1,
      unit_amount_cents: -part, total_cents: -part, tax_rate: rate,
    };
  }).filter((x) => x.total_cents);
  return [...base, ...out];
}

/** Summe ohne Rabattzeilen (für den Mindestbetrag); null, wenn ein Preis offen ist */
function grossOf(items) {
  const base = stripDiscount(items);
  return base.some((it) => it.total_cents == null) ? null : base.reduce((s, it) => s + it.total_cents, 0);
}

/**
 * In der Transaktion: Wertgutschein anrechnen, höchstens amount und das Guthaben. → angerechneter Betrag
 */
async function redeem(conn, voucherId, orderId, amount, userId = null) {
  const v = await repo.lock(conn, voucherId);
  if (!v || v.kind !== 'value' || v.blocked_at || !(amount > 0)) return 0;
  const part = Math.min(amount, Math.max(0, v.balance_cents));
  if (!part) return 0;
  const balance = v.balance_cents - part;
  await repo.update(conn, v.id, { balance_cents: balance }, null);
  await repo.addTransaction(conn, { id: crypto.randomUUID(), voucher_id: v.id, order_id: orderId, type: 'redeem', amount_cents: -part, balance_after: balance, user_id: userId });
  return part;
}

/**
 * In der Transaktion: Betrag zurück auf den Wertgutschein (Storno, Person storniert, Zahlung verfallen).
 * Ist er inzwischen abgelaufen, gilt er wieder so viele Tage wie eingestellt (extend_days).
 */
async function release(conn, voucherId, orderId, amount, { userId = null, note = null } = {}) {
  if (!(amount > 0)) return;
  const v = await repo.lock(conn, voucherId);
  if (!v || v.kind !== 'value') return;
  const balance = v.balance_cents + amount;
  const change = { balance_cents: balance };
  const day = today();
  const s = await repo.settings();
  if (v.valid_until && v.valid_until < day && s.extend_days) change.valid_until = time.addDays(day, s.extend_days);
  await repo.update(conn, v.id, change, null);
  const extended = change.valid_until ? `gültig bis ${time.formatDate(change.valid_until)}` : null;
  await repo.addTransaction(conn, {
    id: crypto.randomUUID(), voucher_id: v.id, order_id: orderId, type: 'release', amount_cents: amount, balance_after: balance,
    note: [note, extended].filter(Boolean).join(', ') || null, user_id: userId,
  });
}

/** Gibt es überhaupt einlösbare Codes? (Sonst zeigt das Buchungsformular kein Feld dafür) */
async function anyRedeemable() {
  const [rows] = await require('../../db/pool').query(
    `SELECT 1 FROM vouchers WHERE blocked_at IS NULL AND (valid_until IS NULL OR valid_until >= ?)
       AND (kind = 'discount' OR balance_cents > 0) LIMIT 1`, [today()]);
  return rows.length > 0;
}

/** Für die Anzeige an einem Auftrag (bzw. einer Zeile mit seinen Spalten): { id, code, kind, balance_cents, valid_until } oder null */
async function forOrder(b) {
  if (!b.voucher_id) return null;
  const v = await repo.findById(b.voucher_id);
  if (!v) return null;
  return { id: v.id, code: v.code, kind: v.kind, balance_cents: v.kind === 'value' ? v.balance_cents : null, valid_until: v.valid_until };
}

/* ---------- Verwaltung ---------- */

async function getOr404(id) {
  const v = await repo.findById(id);
  if (!v) throw new HttpError(404, 'Gutschein nicht gefunden');
  return v;
}

const fmtDate = (d) => (d ? time.formatDate(d) : '');
const centsToField = (c) => (c == null ? '' : (c / 100).toFixed(2).replace('.', ','));

/** Vorgaben für das Formular „Neu“ */
async function emptyForm(kind) {
  const s = await repo.settings();
  const f = { kind: KINDS[kind] ? kind : 'value', count: '1', lang: i18n.MAIN, discount_type: 'percent' };
  if (f.kind === 'value' && s.valid_years) f.valid_until = fmtDate(time.addDays(today(), Math.round(s.valid_years * 365.25)));
  return f;
}

async function toForm(v) {
  const s = await repo.scopes(v.id);
  return {
    kind: v.kind, code: v.code, batch: v.batch || '', note: v.note || '', amount: centsToField(v.initial_cents),
    discount_type: v.discount_percent != null ? 'percent' : 'amount',
    discount_value: v.discount_percent != null ? percentText(v.discount_percent) : centsToField(v.discount_cents),
    valid_from: fmtDate(v.valid_from), valid_until: fmtDate(v.valid_until),
    max_uses: v.max_uses == null ? '' : String(v.max_uses), max_uses_per_email: v.max_uses_per_email == null ? '' : String(v.max_uses_per_email),
    min_total: centsToField(v.min_total_cents), scope_events: s.event, scope_categories: s.category,
    recipient_name: v.recipient_name || '', recipient_email: v.recipient_email || '', dedication: v.dedication || '', lang: v.lang || i18n.MAIN,
  };
}

const list = (body) => (Array.isArray(body) ? body : body == null || body === '' ? [] : [body]).map(String).filter(Boolean);

/** Formular lesen. existing: Gutschein beim Ändern (Art, Code und Betrag bleiben). → { v, scopes, count } */
async function readForm(body, existing = null) {
  const errors = {};
  const kind = existing ? existing.kind : body.kind;
  if (!KINDS[kind]) throw new ValidationError({ kind: 'Bitte die Art wählen.' });
  const v = { kind };
  for (const f of ['batch', 'note', 'recipient_name', 'recipient_email', 'dedication']) v[f] = text(body[f]);
  const limits = { batch: 100, note: 5000, recipient_name: 200, recipient_email: 320, dedication: 1000 };
  for (const [k, n] of Object.entries(limits)) if (v[k] && v[k].length > n) errors[k] = `Höchstens ${n} Zeichen.`;
  if (v.recipient_email && !isAddress(v.recipient_email)) errors.recipient_email = 'Bitte eine gültige E-Mail-Adresse angeben.';
  v.lang = i18n.isActive(text(body.lang)) ? text(body.lang) : i18n.MAIN;

  let count = 1;
  if (!existing) {
    const c = text(body.count) || '1';
    if (!/^\d+$/.test(c) || Number(c) < 1 || Number(c) > MAX_BATCH) errors.count = `Bitte eine Zahl von 1 bis ${MAX_BATCH} angeben.`;
    else count = Number(c);
    const code = text(body.code);
    if (code) {
      if (count > 1) errors.code = 'Ein eigener Code geht nur für einen einzelnen Gutschein.';
      else if (!/^[A-Za-z0-9][A-Za-z0-9-]{3,39}$/.test(code) || codeKey(code).length < 4) errors.code = '4 bis 40 Zeichen: Buchstaben (ohne Umlaute), Ziffern und Bindestrich.';
      else if (await repo.keyExists(codeKey(code))) errors.code = 'Diesen Code gibt es schon.';
      else { v.code = code.toUpperCase(); v.code_key = codeKey(code); }
    }
    if (count > 1 && !v.batch) errors.batch = 'Bitte eine Serie angeben, damit Sie die Codes wiederfinden.';
  }

  if (kind === 'value') {
    if (!existing) {
      const a = parseAmount(body.amount);
      if (a.error) errors.amount = a.error;
      else if (!a.value) errors.amount = 'Bitte den Wert angeben.';
      else { v.initial_cents = a.value; v.balance_cents = a.value; }
    }
    Object.assign(v, { discount_percent: null, discount_cents: null, max_uses: null, max_uses_per_email: null, min_total_cents: null });
  } else {
    const raw = text(body.discount_value);
    if (body.discount_type === 'amount') {
      const a = parseAmount(raw);
      if (a.error) errors.discount_value = a.error;
      else if (!a.value) errors.discount_value = 'Bitte den Rabatt angeben.';
      Object.assign(v, { discount_cents: a.value || null, discount_percent: null });
    } else {
      const p = raw ? raw.replace('%', '').trim().replace(',', '.') : '';
      if (!/^\d{1,3}(\.\d{1,2})?$/.test(p) || Number(p) <= 0 || Number(p) > 100) errors.discount_value = 'Bitte einen Prozentsatz über 0 bis 100 angeben, z. B. 10 oder 12,5.';
      Object.assign(v, { discount_percent: errors.discount_value ? null : Number(p), discount_cents: null });
    }
    for (const k of ['max_uses', 'max_uses_per_email']) {
      const s = text(body[k]);
      if (!s) v[k] = null;
      else if (!/^\d+$/.test(s) || Number(s) < 1 || Number(s) > 1000000) errors[k] = 'Bitte eine Zahl ab 1 angeben oder leer lassen.';
      else v[k] = Number(s);
    }
    const m = parseAmount(body.min_total);
    if (m.error) errors.min_total = m.error;
    v.min_total_cents = m.value || null;
  }

  for (const k of ['valid_from', 'valid_until']) {
    const s = text(body[k]);
    if (!s) { v[k] = null; continue; }
    const d = time.parseDate(s);
    if (!d) errors[k] = 'Bitte ein Datum wie 31.12.2027 angeben.';
    v[k] = d || null;
  }
  if (v.valid_from && v.valid_until && v.valid_until < v.valid_from) errors.valid_until = 'Das Ende liegt vor dem Beginn.';

  const scopes = { event: [], category: [] };
  if (kind === 'discount') {
    scopes.event = [...new Set(list(body.scope_events))];
    scopes.category = [...new Set(list(body.scope_categories))];
    const db = require('../../db/pool');
    if (scopes.event.length) {
      const [rows] = await db.query('SELECT id FROM events WHERE id IN (?)', [scopes.event]);
      if (rows.length !== scopes.event.length) errors.scope_events = 'Eine gewählte Veranstaltung gibt es nicht mehr.';
    }
    if (scopes.category.length) {
      const [rows] = await db.query("SELECT id FROM categories WHERE id IN (?) AND entity_type = 'event'", [scopes.category]);
      if (rows.length !== scopes.category.length) errors.scope_categories = 'Eine gewählte Kategorie gibt es nicht mehr.';
    }
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return { v, scopes, count };
}

/** Anlegen (einer oder eine Serie). → { id (bei einem), count, batch } */
async function create(body, user) {
  const { v, scopes, count } = await readForm(body);
  const ids = [];
  await withTransaction(async (conn) => {
    const taken = new Set();
    for (let i = 0; i < count; i++) {
      const id = crypto.randomUUID();
      const row = { ...v };
      if (!row.code || i > 0) {
        row.code = await uniqueCode(conn, taken);
        row.code_key = codeKey(row.code);
      }
      taken.add(row.code_key);
      await repo.insert(conn, id, row, user.id);
      await repo.setScopes(conn, id, scopes);
      if (row.kind === 'value') {
        await repo.addTransaction(conn, { id: crypto.randomUUID(), voucher_id: id, type: 'issue', amount_cents: row.initial_cents, balance_after: row.initial_cents, user_id: user.id });
      }
      ids.push(id);
    }
  });
  return { id: ids[0], count, batch: v.batch };
}

async function update(id, body, user) {
  const existing = await getOr404(id);
  const { v, scopes } = await readForm(body, existing);
  delete v.kind;
  for (const k of ['initial_cents', 'balance_cents']) delete v[k];
  await withTransaction(async (conn) => {
    await repo.update(conn, id, v, user.id);
    await repo.setScopes(conn, id, scopes);
  });
}

/** Guthaben korrigieren (Wertgutschein): Betrag mit Vorzeichen und Grund */
async function adjust(id, body, user) {
  const v = await getOr404(id);
  if (v.kind !== 'value') throw new ValidationError({ adjust: 'Nur bei Wertgutscheinen.' });
  const raw = text(body.adjust_amount) || '';
  const neg = /^[-−]/.test(raw);
  const a = parseAmount(raw.replace(/^[-+−]\s*/, ''));
  const note = text(body.adjust_note);
  if (a.error || !a.value) throw new ValidationError({ adjust: a.error || 'Bitte einen Betrag angeben, z. B. 10 oder -10.' });
  if (!note) throw new ValidationError({ adjust: 'Bitte einen Grund angeben.' });
  if (note.length > 500) throw new ValidationError({ adjust: 'Der Grund ist zu lang (höchstens 500 Zeichen).' });
  const amount = neg ? -a.value : a.value;
  await withTransaction(async (conn) => {
    const fresh = await repo.lock(conn, id);
    const balance = fresh.balance_cents + amount;
    if (balance < 0) throw new ValidationError({ adjust: `Das Guthaben kann nicht unter 0 fallen (derzeit ${money(fresh.balance_cents)}).` });
    await repo.update(conn, id, { balance_cents: balance }, user.id);
    await repo.addTransaction(conn, { id: crypto.randomUUID(), voucher_id: id, type: 'adjust', amount_cents: amount, balance_after: balance, note, user_id: user.id });
  });
}

async function setBlocked(id, blocked, user) {
  await getOr404(id);
  await withTransaction((conn) => repo.update(conn, id, { blocked_at: blocked ? new Date() : null }, user.id));
}

/** Löschen nur, solange der Code nie eingelöst wurde */
async function remove(id) {
  const v = await getOr404(id);
  if ((await repo.ordersFor(id)).length) throw new ValidationError({ remove: 'Der Code wurde schon bei Buchungen verwendet. Sperren Sie ihn stattdessen.' });
  const tx = await repo.transactions(id);
  if (tx.some((t) => t.type !== 'issue')) throw new ValidationError({ remove: 'Das Guthaben wurde schon verändert. Sperren Sie den Gutschein stattdessen.' });
  await withTransaction((conn) => repo.remove(conn, v.id));
}

/** Alles für die Detailseite */
async function details(id) {
  const v = await getOr404(id);
  const [rows, transactions, scopes, uses] = await Promise.all([repo.ordersFor(id), repo.transactions(id), repo.scopes(id), repo.uses(id)]);
  // Titel, Status und Adresse der Aufträge sagen die Module ihrer Positionen
  const info = await orders.describe([...rows.map((o) => o.id), ...transactions.map((t) => t.order_id).filter(Boolean)]);
  const url = (orderId) => (info[orderId] || {}).url || null;
  return {
    voucher: { ...v, uses: uses.total, state: stateOf(v, uses.total) }, scopes,
    orders: rows.map((o) => ({ ...o, ...(info[o.id] || { title: '', status: null, status_text: '', discount_cents: 0, url: null }) })),
    transactions: transactions.map((t) => ({ ...t, order_url: url(t.order_id) })),
  };
}

/** Auswahl für die Einschränkung: Veranstaltungen (nicht archiviert) und Kategorien */
async function scopeOptions() {
  const db = require('../../db/pool');
  const [events] = await db.query("SELECT id, title FROM events WHERE status <> 'archived' ORDER BY title");
  const [cats] = modules.isEnabled('categories')
    ? await db.query("SELECT id, label FROM categories WHERE entity_type = 'event' ORDER BY sort_order, label") : [[]];
  return { events: events.map((e) => ({ value: e.id, label: e.title })), categories: cats.map((c) => ({ value: c.id, label: c.label })) };
}

/** CSV für Excel (Semikolon, UTF-8 mit BOM) der gefilterten Liste, z. B. zum Drucken oder für ein Mailing */
function exportCsv(rows) {
  const cell = (v) => {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const amount = (c) => (c == null ? '' : (c / 100).toFixed(2).replace('.', ','));
  const head = ['Code', 'Art', 'Wert', 'Restguthaben', 'Rabatt %', 'Rabatt Betrag', 'Gültig ab', 'Gültig bis', 'Zustand', 'Eingelöst', 'Serie', 'Empfänger', 'E-Mail', 'Angelegt'];
  const lines = rows.map((v) => [
    cell(v.code), KINDS[v.kind], amount(v.initial_cents), amount(v.balance_cents), v.discount_percent == null ? '' : percentText(v.discount_percent),
    amount(v.discount_cents), fmtDate(v.valid_from), fmtDate(v.valid_until), STATES[stateOf(v, v.uses)], String(v.uses || 0), cell(v.batch || ''),
    cell(v.recipient_name || ''), cell(v.recipient_email || ''), time.formatDate(new Date(v.created_at).toISOString().slice(0, 10)),
  ].join(';'));
  return '﻿' + [head.join(';'), ...lines].join('\r\n') + '\r\n';
}

/* ---------- Einstellungen ---------- */

const getSettings = () => repo.settings();

async function saveSettings(body, user) {
  const errors = {};
  const v = { redeem_url: text(body.redeem_url), pdf_note: text(body.pdf_note) };
  const years = text(body.valid_years);
  if (!years) v.valid_years = null;
  else if (!/^\d+$/.test(years) || Number(years) < 1 || Number(years) > 30) errors.valid_years = 'Bitte eine Zahl von 1 bis 30 angeben oder leer lassen (unbegrenzt).';
  else v.valid_years = Number(years);
  const days = text(body.extend_days);
  if (!days) v.extend_days = null;
  else if (!/^\d+$/.test(days) || Number(days) > 3650) errors.extend_days = 'Bitte eine Zahl von 0 bis 3650 angeben oder leer lassen.';
  else v.extend_days = Number(days) || null;
  if (v.redeem_url && (!/^https?:\/\/\S+$/i.test(v.redeem_url) || v.redeem_url.length > 500)) errors.redeem_url = 'Bitte eine Adresse wie https://www.example.com/buchen angeben.';
  if (v.pdf_note && v.pdf_note.length > 2000) errors.pdf_note = 'Höchstens 2000 Zeichen.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  await repo.saveSettings(v, user.id);
}

module.exports = {
  KINDS, STATES, TX_TYPES, isEnabled, codeKey, stateOf, valueText, percentText,
  check, anyRedeemable, discountFor, applyDiscount, stripDiscount, grossOf, redeem, release, forOrder,
  getOr404, emptyForm, toForm, create, update, adjust, setBlocked, remove, details, scopeOptions, exportCsv,
  getSettings, saveSettings, list: repo.list, batches: repo.batches, findById: repo.findById,
};
