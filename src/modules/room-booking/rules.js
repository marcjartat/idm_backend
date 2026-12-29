// Art zu buchen: Was man an einem Ort (Standort, Stockwerk, Raum) oder einer Kombination einstellt, gilt auch für alles darin,
// solange dort nichts anderes steht. Jede Angabe wird einzeln übernommen. Eine Kombination übernimmt vom nächsten Ort,
// der alle ihre Räume enthält. Ohne jede Angabe: nur auf Anfrage, Abrechnung außerhalb.
const crypto = require('crypto');
const config = require('../../config');
const db = require('../../db/pool');
const i18n = require('../../lib/i18n');
const time = require('../../lib/time');
const { text, int } = require('../../lib/input');
const { ValidationError } = require('../../lib/errors');
const { paymentProviders } = require('../orders/amounts');


const MODES = { request: 'Nur auf Anfrage', direct: 'Direkt buchbar' };
const PAYMENTS = { external: 'Abrechnung außerhalb', invoice: 'Rechnung', online: 'Online-Zahlung', both: 'Online oder Rechnung' };
const DAYS = { 1: 'Mo', 2: 'Di', 3: 'Mi', 4: 'Do', 5: 'Fr', 6: 'Sa', 7: 'So' };
// Mitternacht lässt sich als Uhrzeit nicht eintragen; dafür gibt es „immer“
const MAX_BUFFER = 1440; // höchstens ein Tag, so weit reicht der Rand der geladenen Belegung

// Angaben, die zusammen übernommen werden; die erste entscheidet, ob hier etwas steht
const GROUPS = [['mode'], ['payment_options'], ['manage_cancel', 'manage_days'], ['min_hours'], ['lead_days'], ['buffer_minutes'],
  ['hours_mode', 'open_days', 'open_from', 'open_until']];
const FIELDS = GROUPS.flat();
const DEFAULTS = {
  mode: 'request', payment_options: 'external', manage_cancel: 0, manage_days: 0, min_hours: 0, lead_days: 0,
  buffer_minutes: 0, hours_mode: 'always', open_days: null, open_from: null, open_until: null,
};

const num = (v) => (v == null ? null : Number(v));

/** Alle Einstellungen laden → { own(id), forLocation(node), forCombination(nodes, id), above… } (nodes aus locations.loadTree) */
async function load() {
  const [rows] = await db.query("SELECT r.*, TIME_FORMAT(r.open_from, '%H:%i') AS open_from, TIME_FORMAT(r.open_until, '%H:%i') AS open_until FROM room_rules r");
  const by = new Map(rows.map((r) => [r.location_id || r.combination_id, { ...r, min_hours: num(r.min_hours) }]));
  /** places: vom nächsten zum entferntesten [{ id, name }] */
  const resolve = (places) => {
    const out = { ...DEFAULTS, from: {} };
    for (const g of GROUPS) {
      const p = places.find((x) => by.has(x.id) && by.get(x.id)[g[0]] != null);
      if (!p) continue;
      for (const f of g) out[f] = by.get(p.id)[f];
      out.from[g[0]] = p.name;
    }
    return out;
  };
  const up = (n) => [...n.ancestors].reverse();
  const common = (nodes) => (nodes.length ? up(nodes[0]).filter((a) => nodes.every((n) => n.ancestors.some((x) => x.id === a.id))) : []);
  return {
    own: (id) => by.get(id) || null,
    forLocation: (n) => resolve([n, ...up(n)]), aboveLocation: (n) => resolve(up(n)),
    forCombination: (id, nodes) => resolve([{ id, name: '' }, ...common(nodes)]), aboveCombination: (nodes) => resolve(common(nodes)),
  };
}

/* ---------- Was daraus folgt ---------- */

/** Zahlungsarten → { online: [Anbieter], invoice } oder null: außerhalb abgerechnet. Online ohne eingerichteten Anbieter: beides leer */
function payChoices(options) {
  if (options === 'external') return null;
  return { online: ['online', 'both'].includes(options) ? paymentProviders() : [], invoice: ['invoice', 'both'].includes(options) };
}

/** Ohne eingerichteten Anbieter bleibt von „online“ und „Online oder Rechnung“ die Rechnung */
const usablePayment = (options) => (['online', 'both'].includes(options) && !paymentProviders().length ? 'invoice' : options);

/** Lässt sich grundsätzlich direkt buchen? t: Raum mit pricing (prices.js) und rules */
function isDirect(t) {
  if (t.rules.mode !== 'direct') return false;
  if (t.pricing.mode === 'free') return true;
  if (!t.pricing.rows.some((r) => r.is_public)) return false;
  const pay = payChoices(t.rules.payment_options);
  return !pay || pay.invoice || pay.online.length > 0;
}

const weekday = (date) => new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** Warum dieser Zeitraum nicht direkt buchbar ist → Texte in lang; leer = nichts dagegen. v: aus requests.readSpan */
function obstacles(t, v, price, lang, { needsPersons = false } = {}) {
  const r = t.rules;
  const T = (key, vars) => i18n.t(lang, `room.why.${key}`, vars);
  const out = [];
  if (r.hours_mode === 'set') {
    let ok = !(v.start_time && v.start_time < r.open_from) && !(v.end_time && v.end_time > r.open_until);
    // Beginn nach Schluss oder Ende vor Beginn der buchbaren Zeit
    if ((v.start_time && v.start_time >= r.open_until) || (v.end_time && v.end_time <= r.open_from)) ok = false;
    for (let d = v.first_date; ok && d <= v.last_date; d = time.addDays(d, 1)) ok = r.open_days.includes(String(weekday(d)));
    if (!ok) out.push(T('hours'));
  }
  if (r.min_hours > 0 && v.first_date === v.last_date && (v.start_time || v.end_time)
    && minutes(v.end_time || '24:00') - minutes(v.start_time || '00:00') < r.min_hours * 60) out.push(T('short', { hours: number(r.min_hours, lang) }));
  if (r.lead_days > 0 && time.daysBetween(time.todayIn(config.timezone), v.first_date) < r.lead_days) out.push(T('lead', { days: r.lead_days }));
  if (v.persons && t.capacity && v.persons > t.capacity) out.push(T('persons', { n: t.capacity }));
  if (price == null) out.push(T(needsPersons ? 'need_persons' : 'price'));
  return out;
}

const number = (n, lang) => Number(n).toLocaleString(i18n.locale(lang));

/** Bedingungen in Worten für Kund:innen: buchbare Zeiten, Mindestdauer, Vorlauf, Stornofrist */
function conditions(r, lang) {
  const T = (key, vars) => i18n.t(lang, `room.rule.${key}`, vars);
  const day = new Intl.DateTimeFormat(i18n.locale(lang), { weekday: 'short', timeZone: 'UTC' });
  const names = (r.open_days || '').split('').map((d) => day.format(new Date(Date.UTC(2024, 0, Number(d))))); // 1.1.2024 war ein Montag
  return [
    r.hours_mode === 'set' && T('hours', { days: names.join(', '), from: r.open_from, until: r.open_until }),
    r.min_hours > 0 && T('min', { n: number(r.min_hours, lang) }),
    r.lead_days > 0 && T('lead', { n: r.lead_days }),
    r.manage_cancel && (r.manage_days > 0 ? T('cancel', { n: r.manage_days }) : T('cancel_start')),
  ].filter(Boolean);
}

/** Für Listen in der Verwaltung: „Direkt buchbar · Online oder Rechnung“ */
const summary = (r) => [MODES[r.mode], PAYMENTS[r.payment_options]].join(' · ');

/** Jede Angabe in Worten, für Vorgaben im Formular */
const words = (r) => ({
  mode: MODES[r.mode], payment_options: PAYMENTS[r.payment_options],
  manage_cancel: r.manage_cancel ? `erlaubt, bis ${r.manage_days || 0} Tag(e) vor Beginn` : 'nicht erlaubt',
  min_hours: r.min_hours ? `${String(r.min_hours).replace('.', ',')} Std.` : 'keine', lead_days: r.lead_days ? `${r.lead_days} Tag(e)` : 'keiner',
  buffer_minutes: r.buffer_minutes ? `${r.buffer_minutes} Min.` : 'keine',
  hours_mode: r.hours_mode === 'set' ? `${r.open_days.split('').map((d) => DAYS[d]).join(', ')}, ${r.open_from}–${r.open_until}` : 'immer',
});

/* ---------- Formular ---------- */

const str = (v) => (v == null ? '' : String(v).replace('.', ','));

const toForm = (r) => (r ? {
  mode: r.mode || '', payment_options: r.payment_options || '', manage_cancel: r.manage_cancel == null ? '' : String(r.manage_cancel), manage_days: str(r.manage_days),
  min_hours: str(r.min_hours), lead_days: str(r.lead_days), buffer_minutes: str(r.buffer_minutes), hours_mode: r.hours_mode || '',
  open_days: (r.open_days || '').split(''), open_from: r.open_from || '', open_until: r.open_until || '',
} : {});

function read(body) {
  const errors = {};
  const v = Object.fromEntries(FIELDS.map((f) => [f, null]));
  if (MODES[body.mode]) v.mode = body.mode;
  if (PAYMENTS[body.payment_options]) v.payment_options = body.payment_options;

  const whole = (f, max) => {
    const n = int(body[f], { min: 0, max });
    if (n.error) errors[f] = n.error;
    return n.value;
  };
  if (['0', '1'].includes(body.manage_cancel)) {
    v.manage_cancel = Number(body.manage_cancel);
    v.manage_days = v.manage_cancel ? whole('manage_days', 365) || 0 : 0;
  }
  if (text(body.min_hours)) {
    const h = Number(text(body.min_hours).replace(',', '.'));
    if (!(h >= 0 && h <= 24)) errors.min_hours = 'Bitte Stunden zwischen 0 und 24 angeben, z. B. 2 oder 1,5.';
    else v.min_hours = Math.round(h * 100) / 100;
  }
  v.lead_days = whole('lead_days', 365);
  v.buffer_minutes = whole('buffer_minutes', MAX_BUFFER);
  if (body.hours_mode === 'always') v.hours_mode = 'always';
  if (body.hours_mode === 'set') {
    const days = [].concat(body.open_days || []).map(String).filter((d) => DAYS[d]);
    v.hours_mode = 'set';
    v.open_days = [...new Set(days)].sort().join('');
    v.open_from = time.parseTime(body.open_from);
    v.open_until = time.parseTime(body.open_until);
    if (!days.length) errors.open_days = 'Bitte mindestens einen Wochentag wählen.';
    if (!v.open_from || !v.open_until) errors.open_from = 'Bitte Uhrzeiten wie 08:00 und 22:00 angeben.';
    else if (v.open_until <= v.open_from) errors.open_from = 'Das Ende muss nach dem Beginn liegen.';
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return v;
}

/** ref: { location_id } oder { combination_id }. Ist alles leer, gilt wieder nur das Übernommene */
async function save(ref, body, user) {
  const v = read(body);
  const [[col, id]] = Object.entries(ref);
  if (FIELDS.every((f) => v[f] == null)) return db.query(`DELETE FROM room_rules WHERE ${col} = ?`, [id]);
  return db.query(
    `INSERT INTO room_rules (id, ${col}, ${FIELDS.join(', ')}, updated_by_user_id) VALUES (?, ?, ${FIELDS.map(() => '?').join(', ')}, ?)
     ON DUPLICATE KEY UPDATE ${FIELDS.map((f) => `${f} = VALUES(${f})`).join(', ')}, updated_by_user_id = VALUES(updated_by_user_id)`,
    [crypto.randomUUID(), id, ...FIELDS.map((f) => v[f]), user.id]);
}

module.exports = { MODES, PAYMENTS, DAYS, load, payChoices, usablePayment, isDirect, obstacles, conditions, summary, words, toForm, save };
