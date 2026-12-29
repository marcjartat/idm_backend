// Belegung: Was ist wann belegt? Aus Terminen (samt Entwürfen, ohne abgesagte), zugesagten und direkt gebuchten Räumen und Sperren von Hand.
// Ein Ort belegt immer auch alle Orte darin. Für das Team sind Konflikte Hinweise und verhindern nichts; direkt buchen geht nur ohne Konflikt.
const crypto = require('crypto');
const config = require('../../config');
const db = require('../../db/pool');
const { withTransaction } = require('../../db/pool');
const time = require('../../lib/time');
const occRepo = require('../events/occurrences.repository');
const occService = require('../events/occurrences.service');
const locations = require('../locations/locations.service');
const rooms = require('./rooms.service');
const requests = require('./requests.service');
const prices = require('./prices');
const { findIssues, slices } = require('./issues');
const { text, lengthErrors } = require('../../lib/input');
const { HttpError, ValidationError } = require('../../lib/errors');

const familyIn = (tree) => (id) => { const n = tree.byId.get(id); return n ? [id, ...locations.descendantIds(n)] : [id]; };
const ms = (date, t, tz) => time.localToUtc(date, t, tz).getTime();
const nextDay = (date) => time.addDays(date, 1);

/* ---------- Sperren ---------- */

const BLOCK_COLS = `b.id, b.reason, DATE_FORMAT(b.first_date, '%Y-%m-%d') AS first_date, TIME_FORMAT(b.start_time, '%H:%i') AS start_time,
  DATE_FORMAT(b.last_date, '%Y-%m-%d') AS last_date, TIME_FORMAT(b.end_time, '%H:%i') AS end_time`;

/** Sperren, die den Zeitraum berühren (to null = alle ab from), mit ihren Orten */
async function blocks({ id = null, from = null, to = null, tree }) {
  const where = [];
  const params = [];
  if (id) { where.push('b.id = ?'); params.push(id); }
  if (from) { where.push('b.last_date >= ?'); params.push(from); }
  if (to) { where.push('b.first_date <= ?'); params.push(to); }
  const [rows] = await db.query(`SELECT ${BLOCK_COLS} FROM room_blocks b ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY b.first_date, b.start_time, b.reason`, params);
  if (!rows.length) return [];
  const [parts] = await db.query('SELECT block_id, location_id FROM room_block_locations WHERE block_id IN (?)', [rows.map((b) => b.id)]);
  return rows.map((b) => {
    const ids = new Set(parts.filter((p) => p.block_id === b.id).map((p) => p.location_id));
    return { ...b, rooms: tree.flat.filter((n) => ids.has(n.id)), when: blockText(b) };
  }).filter((b) => b.rooms.length);
}

/** '12.03.2027, 09:00–12:00', '12.03.–14.03.2027', '12.03.2027, 18:00 – 14.03.2027, 12:00' */
function blockText(b) {
  const day = (d) => time.formatDate(d, { weekday: true });
  if (!b.start_time && !b.end_time) return time.formatDateRange(b.first_date, b.last_date);
  if (b.first_date === b.last_date) return `${day(b.first_date)}, ${b.start_time || '00:00'}–${b.end_time || '24:00'}`;
  return `${day(b.first_date)}${b.start_time ? `, ${b.start_time}` : ''} – ${day(b.last_date)}${b.end_time ? `, ${b.end_time}` : ''}`;
}

async function blockOr404(id) {
  const [b] = await blocks({ id, tree: await locations.loadTree() });
  if (!b) throw new HttpError(404, 'Sperre nicht gefunden');
  return b;
}

const blockForm = (b) => ({ ...b, start_time: b.start_time || '', end_time: b.end_time || '', rooms: b.rooms.map((n) => n.id) });

async function readBlock(body, existing) {
  const errors = {};
  const v = { reason: text(body.reason), first_date: time.parseDate(body.first_date), last_date: text(body.last_date) ? time.parseDate(body.last_date) : null };
  if (!v.reason) errors.reason = 'Bitte einen Grund angeben, z. B. Umbau.';
  Object.assign(errors, lengthErrors(v, { reason: 255 }));
  if (!v.first_date) errors.first_date = 'Bitte ein gültiges Datum angeben.';
  if (text(body.last_date) && !v.last_date) errors.last_date = 'Bitte ein gültiges Datum angeben.';
  v.last_date = v.last_date || v.first_date;
  for (const f of ['start_time', 'end_time']) {
    v[f] = text(body[f]) ? time.parseTime(body[f]) : null;
    if (text(body[f]) && !v[f]) errors[f] = 'Bitte eine Uhrzeit wie 09:00 angeben.';
  }
  if (v.first_date && !errors.last_date && !errors.end_time) {
    if (v.last_date < v.first_date) errors.last_date = 'Das Ende liegt vor dem Beginn.';
    else if (v.last_date === v.first_date && v.end_time && v.end_time <= (v.start_time || '00:00')) errors.end_time = 'Das Ende liegt nicht nach dem Beginn. Geht die Sperre über Mitternacht, beim letzten Tag den Folgetag angeben.';
  }
  const { byId } = await locations.loadTree();
  const before = new Set(existing ? existing.rooms.map((n) => n.id) : []);
  let ids = rooms.list(body.rooms);
  if (!ids.length) errors.rooms = 'Bitte mindestens einen Ort wählen.';
  else if (ids.some((id) => !byId.has(id) || byId.get(id).is_online || (!byId.get(id).is_active && !before.has(id)))) errors.rooms = 'Einen der Orte gibt es nicht mehr oder er ist deaktiviert.';
  else ids = ids.filter((id) => !byId.get(id).ancestors.some((a) => ids.includes(a.id))); // im größeren Ort schon enthalten
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return { v, ids };
}

const BLOCK_FIELDS = ['reason', 'first_date', 'start_time', 'last_date', 'end_time'];

async function saveBlock(id, body, user) {
  const { v, ids } = await readBlock(body, id ? await blockOr404(id) : null);
  const key = id || crypto.randomUUID();
  await withTransaction(async (conn) => {
    const vals = BLOCK_FIELDS.map((f) => v[f]);
    if (id) await conn.query(`UPDATE room_blocks SET ${BLOCK_FIELDS.map((f) => `${f} = ?`).join(', ')}, updated_by_user_id = ? WHERE id = ?`, [...vals, user.id, id]);
    else await conn.query(`INSERT INTO room_blocks (${BLOCK_FIELDS.join(', ')}, id, created_by_user_id, updated_by_user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [...vals, key, user.id, user.id]);
    await conn.query('DELETE FROM room_block_locations WHERE block_id = ?', [key]);
    await conn.query('INSERT INTO room_block_locations (block_id, location_id) VALUES ?', [ids.map((x) => [key, x])]);
  });
  return key;
}

async function removeBlock(id) {
  await blockOr404(id);
  await db.query('DELETE FROM room_blocks WHERE id = ?', [id]);
}

/* ---------- Laute Nachbarn ---------- */

async function noisePairs() {
  const [rows] = await db.query('SELECT location_id AS a, other_location_id AS b FROM room_noise_pairs');
  return rows.map((r) => [r.a, r.b]);
}

async function noiseList() {
  const { byId } = await locations.loadTree();
  return (await noisePairs()).map(([a, b]) => ({ a: byId.get(a), b: byId.get(b) })).filter((p) => p.a && p.b)
    .sort((x, y) => x.a.name.localeCompare(y.a.name, 'de') || x.b.name.localeCompare(y.b.name, 'de'));
}

const pair = (body) => [String(body.a || ''), String(body.b || '')].sort();

async function addNoise(body) {
  const { byId } = await locations.loadTree();
  const [a, b] = pair(body);
  const [na, nb] = [byId.get(a), byId.get(b)];
  const fail = (noise) => { throw new ValidationError({ noise }); };
  if (!na || !nb || na.is_online || nb.is_online) fail('Bitte zwei Räume wählen.');
  if (a === b) fail('Bitte zwei verschiedene Räume wählen.');
  if (na.ancestors.some((n) => n.id === b) || nb.ancestors.some((n) => n.id === a)) fail(`„${na.name}“ und „${nb.name}“ liegen ineinander. Bitte zwei getrennte Räume wählen.`);
  await db.query('INSERT IGNORE INTO room_noise_pairs (location_id, other_location_id) VALUES (?, ?)', [a, b]);
}

const removeNoise = (body) => db.query('DELETE FROM room_noise_pairs WHERE location_id = ? AND other_location_id = ?', pair(body));

/* ---------- Belegungen eines Zeitraums ---------- */

/** Zeitblock eines Termins als Zeitraum. Ohne Ende: bis Tagesende. „Zeit folgt“: der ganze Tag, vorsorglich. */
function sessionSpan(s, tz) {
  if (s.time_mode !== 'timed') return [ms(s.session_date, null, tz), ms(nextDay(s.session_date), null, tz)];
  return [ms(s.session_date, s.start_time, tz), s.end_time ? ms(time.sessionEndDate(s), s.end_time, tz) : ms(nextDay(s.session_date), null, tz)];
}

/** Raumanfrage als Belegung; Zeitzone vom (ersten) Raum */
function requestItem(r, tree) {
  const n = tree.byId.get(r.target.ids[0]);
  const tz = (n && n.effective.timezone.value) || config.timezone;
  const oneDay = r.first_date === r.last_date;
  return {
    source: r.id, kind: 'rental', title: `${r.company || `${r.first_name} ${r.last_name}`} (${r.number})`, draft: false, href: `/admin/rooms/requests/${r.id}`, ids: r.target.ids,
    start: ms(r.first_date, r.start_time, tz), end: r.end_time ? ms(r.last_date, r.end_time, tz) : ms(nextDay(r.last_date), null, tz),
    day: r.first_date, time: !r.start_time && !r.end_time ? 'ganztägig' : oneDay ? `${r.start_time || '00:00'}–${r.end_time || '24:00'}` : r.when, when: r.when,
  };
}

/** Alle Belegungen, die den Zeitraum berühren (lokale Tage); ein Tag Rand wegen Zeitzonen und Blöcken über Mitternacht */
async function occupations(from, to, tree) {
  const range = { from: time.addDays(from, -1), to: time.addDays(to, 1) };
  const physical = (ids) => ids.filter((id) => tree.byId.has(id) && !tree.byId.get(id).is_online);
  const list = (await occService.hydrate(await occRepo.list(range))).filter((o) => o.status !== 'cancelled');
  const out = [];
  for (const o of list) {
    for (const s of o.sessions) {
      const ids = physical(s.locationIds);
      if (!ids.length) continue;
      const [start, end] = sessionSpan(s, o.timezone);
      out.push({
        source: o.id, kind: 'occurrence', title: o.event_title, draft: o.status === 'draft', href: `/admin/occurrences/${o.id}`, ids, start, end,
        day: s.session_date, time: time.formatSessionTime(s), when: `${time.formatDate(s.session_date, { weekday: true })}, ${time.formatSessionTime(s)}`,
      });
    }
  }
  // Zugesagt, gebucht oder für eine laufende Online-Zahlung gehalten
  const rentals = await requests.find({ status: ['confirmed', 'pending'], ...range });
  for (const r of rentals) if (r.status === 'confirmed' || new Date(r.hold_until) > new Date()) out.push(requestItem(r, tree));
  for (const b of await blocks({ ...range, tree })) {
    // Orte einer Sperre können in verschiedenen Zeitzonen liegen
    for (const n of b.rooms) {
      const tz = n.effective.timezone.value || config.timezone;
      out.push({
        source: b.id, kind: 'block', title: b.reason, draft: false, href: `/admin/rooms/occupancy/blocks/${b.id}`, ids: [n.id],
        start: ms(b.first_date, b.start_time, tz), end: b.end_time ? ms(b.last_date, b.end_time, tz) : ms(nextDay(b.last_date), null, tz),
        day: b.first_date, time: !b.start_time && !b.end_time ? 'ganztägig' : b.first_date === b.last_date ? `${b.start_time || '00:00'}–${b.end_time || '24:00'}` : b.when, when: b.when,
      });
    }
  }
  return out;
}

const within = (items, start, end) => items.filter((x) => x.start < end && x.end > start);

const context = async (tree) => ({ family: familyIn(tree), noise: await noisePairs(), effectsFor: rooms.reach });

/* ---------- Konflikte in Worten ---------- */

const quote = (s) => `„${s}“`;
const both = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} und ${list[list.length - 1]}`);
const nameOf = (x) => (x.kind === 'block' ? `Sperre ${quote(x.title)}` : `${quote(x.title)}${x.draft ? ' (Entwurf)' : ''}`);

/** Gleiche Konflikte über mehrere Tage zusammenfassen → [{ type, text, href }], Doppelbelegungen zuerst */
function describe(issues, tree, focus = null) {
  const names = (ids) => both([...new Set(ids)].map((id) => quote((tree.byId.get(id) || {}).name || '?')));
  const groups = new Map();
  for (const i of issues) {
    const others = [].concat(i.b);
    const key = [i.type, ...[i.a, ...others].map((x) => x.source).sort(), ...[...i.rooms].sort()].join();
    if (!groups.has(key)) groups.set(key, { ...i, others, days: new Map() });
    // Aus Sicht eines Termins zählt, wann der andere den Raum belegt
    const at = i.type !== 'cut' && focus === i.a.source ? i.b : i.a;
    groups.get(key).days.set(at.when, at.start);
  }
  const order = { double: 0, cut: 1, noise: 2 };
  return [...groups.values()].sort((x, y) => order[x.type] - order[y.type] || x.a.start - y.a.start).map((g) => {
    const days = [...g.days].sort((x, y) => x[1] - y[1]).map(([when]) => when);
    const when = days[0] + (days.length > 1 ? ` und ${days.length === 2 ? 'einem weiteren Tag' : `${days.length - 1} weiteren Tagen`}` : '');
    const by = [...new Map(g.others.map((x) => [x.source, x])).values()];
    const other = focus && g.a.source !== focus ? g.a : by.find((x) => x.source !== focus) || by[0];
    const r = names(g.rooms);
    const many = g.rooms.length > 1;
    let textOut;
    if (g.type === 'double') {
      textOut = focus ? `Doppelt belegt: ${r} ${many ? 'sind' : 'ist'} am ${when} auch durch ${nameOf(other)} belegt.`
        : `Doppelt belegt: ${r} am ${when} durch ${nameOf(g.a)} und ${both(by.map(nameOf))}.`;
    } else if (g.type === 'cut') {
      textOut = `Nicht erreichbar: ${r}${focus === g.a.source ? '' : ` für ${nameOf(g.a)}`} am ${when}, weil ${both(by.map((x) => (x.source === focus ? (x.kind === 'rental' ? 'diese Anfrage' : 'dieser Termin') : nameOf(x))))} den Weg dorthin belegt.`;
    } else {
      textOut = `Möglicherweise laut: ${r} sind am ${when} gleichzeitig belegt, durch ${focus ? `${[g.a, ...by].find((x) => x.source === focus).kind === 'rental' ? 'diese Anfrage' : 'diesen Termin'} und ${nameOf(other)}` : `${nameOf(g.a)} und ${both(by.map(nameOf))}`}.`;
    }
    return { type: g.type, text: textOut, href: other.href };
  });
}

/** Hinweise zu einem Termin für sein Formular */
async function warningsFor(occurrence) {
  if (!occurrence.id || occurrence.status === 'cancelled' || !occurrence.first_date) return [];
  const tree = await locations.loadTree();
  const items = await occupations(occurrence.first_date, occurrence.last_date, tree);
  if (!items.some((x) => x.source === occurrence.id)) return [];
  return describe(await findIssues(items, await context(tree), occurrence.id), tree, occurrence.id);
}

/** Hinweise zu einer offenen oder zugesagten Raumanfrage, so als wäre sie zugesagt */
async function warningsForRequest(r) {
  const tree = await locations.loadTree();
  const items = (await occupations(r.first_date, r.last_date, tree)).filter((x) => x.source !== r.id);
  return describe(await findIssues([requestItem(r, tree), ...items], await context(tree), r.id), tree, r.id);
}

/**
 * Freigegebene Räume und Kombinationen für einen Zeitraum, passende zuerst. span: aus requests.readSpan
 * → { when, free, rooms: [{ ...Raum, state: free | busy, small, issues, open, price }] }
 */
async function findRooms(span) {
  const [tree, targets, open] = await Promise.all([locations.loadTree(), requests.targets(), requests.find({ status: ['requested'], from: span.first_date, to: span.last_date })]);
  const [items, ctx] = await Promise.all([occupations(span.first_date, span.last_date, tree), context(tree)]);
  const list = [];
  for (const t of targets) {
    const r = { ...span, id: 'suche', first_name: '', last_name: '', number: '', when: '', target: t };
    const issues = describe(await findIssues([requestItem(r, tree), ...items], ctx, r.id), tree, r.id);
    const q = prices.quote(t.pricing, span, { internal: true });
    const price = q.options.length > 1 ? q.options.map((o) => `${o.label}: ${requests.money(o.cents)}`).join(', ') : requests.priceLine({ price_cents: q.cents });
    list.push({
      ...t, size: requests.sizeText(t.dimensions), issues, state: issues.some((i) => i.type === 'double') ? 'busy' : 'free', small: !!(span.persons && t.capacity && span.persons > t.capacity),
      open: await requests.rivals(r, { tree, open }), price: q.cents == null && q.needsPersons ? 'Personenzahl angeben' : price,
    });
  }
  const rank = (x) => (x.state === 'busy' ? 2 : 0) + (x.small ? 1 : 0);
  list.sort((a, b) => rank(a) - rank(b));
  return { when: requests.spanText(span), free: list.filter((x) => !rank(x)).length, rooms: list };
}

/* ---------- Übersicht ---------- */

/**
 * Stand aller Orte an einem Tag → Map id → { entries, part, cut, needed }
 *   entries: Belegungen des Orts; part: nur etwas darin ist belegt; cut/needed: zeitweise nicht erreichbar bzw. als Zugang gebraucht
 */
async function dayState(items, date, tree) {
  const [start, end] = [ms(date, null, config.timezone), ms(nextDay(date), null, config.timezone)];
  const today = within(items, start, end).sort((a, b) => a.start - b.start);
  const family = familyIn(tree);
  const state = new Map(tree.flat.map((n) => [n.id, { entries: [], part: false, cut: false, needed: false }]));
  for (const x of today) {
    for (const id of new Set(x.ids.flatMap(family))) state.get(id).entries.push(x);
    for (const id of x.ids) for (const a of tree.byId.get(id).ancestors) state.get(a.id).part = true;
  }
  const parts = slices(today, start, end).map((l) => l.flatMap((x) => x.ids));
  const users = today.filter((x) => x.kind !== 'block'); // ein gesperrter Raum braucht keinen Zugang
  const effects = today.length ? await rooms.reach([...parts, ...users.map((x) => x.ids)]) : null;
  if (effects) {
    effects.slice(0, parts.length).forEach((e) => e.cut.forEach((x) => { state.get(x.id).cut = true; }));
    effects.slice(parts.length).forEach((e) => e.needed.forEach((x) => { state.get(x.id).needed = true; }));
  }
  return state;
}

const DAYS = 7;

/** Tabelle Orte × Tage ab einem Datum, dazu Konflikte und Sperren */
async function overview(query) {
  const today = time.todayIn(config.timezone);
  const from = time.parseDate(query.datum) || today;
  const days = Array.from({ length: DAYS }, (_, i) => time.addDays(from, i));
  const to = days[DAYS - 1];
  const tree = await locations.loadTree();
  const site = tree.byId.get(String(query.standort || ''));
  const shown = tree.flat.filter((n) => !n.is_online && n.is_active && (!site || n.id === site.id || n.ancestors.some((a) => a.id === site.id)));
  const items = await occupations(from, to, tree);
  const states = [];
  for (const d of days) states.push(await dayState(items, d, tree));

  const visible = new Set(shown.map((n) => n.id));
  const family = familyIn(tree);
  const span = within(items, ms(from, null, config.timezone), ms(nextDay(to), null, config.timezone))
    .filter((x) => !site || x.ids.flatMap(family).some((id) => visible.has(id)));
  return {
    from, to, today, days: days.map((d) => ({ date: d, label: time.formatDate(d, { weekday: true }) })),
    prev: time.addDays(from, -DAYS), next: time.addDays(from, DAYS), site: site ? site.id : '',
    sites: tree.flat.filter((n) => n.depth === 0 && !n.is_online && n.is_active).map((n) => ({ value: n.id, label: n.name })),
    rows: shown.map((n) => ({ id: n.id, name: n.name, depth: n.depth, type: n.type_label, cells: states.map((s) => s.get(n.id)) })),
    issues: describe(await findIssues(span, await context(tree)), tree),
    blocks: (await blocks({ from: from < today ? from : today, tree })).filter((b) => b.rooms.some((n) => visible.has(n.id) || (site && site.ancestors.some((a) => a.id === n.id)))),
    count: span.length,
  };
}

/** Stand eines Tags für den Raumplan: { date, label, places: { [id]: { state, entries: [{ title, time, href, draft, kind }] } } } */
async function dayForPlan(value) {
  const date = time.parseDate(value) || time.todayIn(config.timezone);
  const tree = await locations.loadTree();
  const state = await dayState(await occupations(date, date, tree), date, tree);
  const places = {};
  for (const [id, s] of state) {
    places[id] = {
      state: s.entries.length ? 'busy' : s.cut ? 'cut' : s.needed ? 'needed' : s.part ? 'part' : 'free',
      entries: s.entries.map((x) => ({ title: x.title, time: x.time, href: x.href, draft: x.draft, kind: x.kind })),
    };
  }
  return { date, label: time.formatDate(date, { weekday: true }), places };
}

/** Belegungen, die r denselben Raum streitig machen; buffer: Minuten Abstand zu anderen (nicht zu Sperren) */
function clashes(r, items, tree, buffer) {
  const me = requestItem(r, tree);
  const family = familyIn(tree);
  const mine = new Set(me.ids.flatMap(family));
  return items.filter((x) => {
    const gap = x.kind === 'block' ? 0 : buffer * 60000;
    return x.source !== r.id && x.start < me.end + gap && x.end > me.start - gap && (x.ids.some((id) => mine.has(id)) || x.ids.flatMap(family).some((id) => mine.has(id)));
  });
}

/** Für Direktbuchungen, ohne Einzelheiten nach außen → 'busy' | 'check' (Zugang oder Lärm betroffen, das Team soll schauen) | 'free' */
async function availability(r, buffer) {
  const tree = await locations.loadTree();
  const items = (await occupations(r.first_date, r.last_date, tree)).filter((x) => x.source !== r.id);
  if (clashes(r, items, tree, buffer).length) return 'busy';
  return (await findIssues([requestItem(r, tree), ...items], await context(tree), r.id)).length ? 'check' : 'free';
}

/** Beginn als Zeitpunkt, in der Zeitzone des Raums */
const startOf = async (r) => new Date(requestItem(r, await locations.loadTree()).start);

module.exports = { availability, startOf, blockOr404, blockForm, saveBlock, removeBlock, noiseList, addNoise, removeNoise, warningsFor, warningsForRequest, findRooms, overview, dayForPlan, describe };
