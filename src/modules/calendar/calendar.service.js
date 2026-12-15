const config = require('../../config');
const modules = require('../../lib/modules');
const time = require('../../lib/time');
const holidays = require('../../lib/holidays');
const occRepo = require('../events/occurrences.repository');
const occService = require('../events/occurrences.service');
const eventExtensions = require('../events/extensions');
const locations = require('../locations/locations.service');

// Monatskalender der Verwaltung: alle Termine (auch Entwürfe und abgesagte), Balken über mehrere Tage,
// Farbe aus dem ersten farbigen Badge der Veranstaltung (z. B. Kategorie), Belegung aus dem Modul Buchungen.

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

const pad = (n) => String(n).padStart(2, '0');
/** Wochentag 0 = Montag … 6 = Sonntag */
const weekday = (date) => { const [y, m, d] = date.split('-').map(Number); return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; };
const lastOfMonth = (y, m) => `${y}-${pad(m)}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;

/** ?monat=2027-03 → { y, m }; sonst der aktuelle Monat in der Zeitzone der Instanz */
function parseMonth(value) {
  const hit = MONTH_RE.exec(String(value || ''));
  if (hit && +hit[1] >= 1970 && +hit[1] <= 2200) return { y: +hit[1], m: +hit[2] };
  const today = time.todayIn(config.timezone);
  return { y: +today.slice(0, 4), m: +today.slice(5, 7) };
}

const monthKey = ({ y, m }) => `${y}-${pad(m)}`;
const shiftMonth = ({ y, m }, n) => { const i = y * 12 + (m - 1) + n; return { y: Math.floor(i / 12), m: (i % 12) + 1 }; };

/**
 * Balken einer Woche in Zeilen: erst nach Beginn, bei gleichem Beginn die längeren zuerst,
 * jeder Balken in die erste Zeile, in der er nichts überdeckt.
 */
function weekLanes(weekStart, items) {
  const weekEnd = time.addDays(weekStart, 6);
  const inWeek = items
    .filter((x) => x.first_date <= weekEnd && x.last_date >= weekStart)
    .sort((a, b) => a.first_date.localeCompare(b.first_date) || b.last_date.localeCompare(a.last_date) || a.title.localeCompare(b.title));
  const lanes = [];
  for (const x of inWeek) {
    const c0 = Math.max(0, time.daysBetween(weekStart, x.first_date));
    const c1 = Math.min(6, time.daysBetween(weekStart, x.last_date));
    let lane = lanes.find((l) => l.every((e) => e.c1 < c0 || e.c0 > c1));
    if (!lane) { lane = []; lanes.push(lane); }
    lane.push({ item: x, c0, c1, starts: x.first_date >= weekStart, ends: x.last_date <= weekEnd });
  }
  return lanes;
}

/** Kategorien der Veranstaltungen für die Filter (nur mit dem Modul Kategorien) */
async function categoryChips() {
  if (!modules.isEnabled('categories')) return [];
  const target = require('../categories/targets').get('event');
  if (!target) return [];
  const color = require('../../lib/color');
  return (await require('../categories/categories.repository').list(target))
    .filter((c) => c.is_active)
    .map((c) => ({ key: c.slug, label: c.label, badge: color.badge(c.badge_bg, c.badge_fg) }));
}

/** Oberste Orte (Standorte) für die Filter */
const siteChips = (tree) => tree.flat.filter((n) => n.depth === 0 && n.is_active).map((n) => ({ key: n.id, label: n.name }));

const bookingsOn = () => modules.isEnabled('bookings');

/**
 * Daten eines Monats.
 *   query: monat, kategorie (Kürzel), standort (Ort-ID inkl. Unterorte), termin (ausgewählt)
 */
async function month(query = {}) {
  const ym = parseMonth(query.monat);
  const first = `${ym.y}-${pad(ym.m)}-01`;
  const last = lastOfMonth(ym.y, ym.m);
  const gridStart = time.addDays(first, -weekday(first));
  const gridEnd = time.addDays(last, 6 - weekday(last));
  const today = time.todayIn(config.timezone);

  const tree = await locations.loadTree();
  const f = { from: gridStart, to: gridEnd };
  const filter = { kategorie: '', standort: '' };
  if (query.standort) {
    const n = tree.byId.get(String(query.standort));
    f.locationIds = n ? [n.id, ...locations.descendantIds(n)] : [];
    filter.standort = n ? n.id : '';
  }
  if (query.kategorie && modules.isEnabled('categories')) {
    const ids = await eventExtensions.filterIds({ category: String(query.kategorie) });
    if (ids) f.eventIds = [...ids];
    filter.kategorie = String(query.kategorie);
  }

  const rows = await occService.hydrate(await occRepo.list(f));
  const items = await decorate(rows, tree);

  // Wochen mit Tagen und Balken
  const weeks = [];
  for (let ws = gridStart; ws <= last; ws = time.addDays(ws, 7)) {
    const days = Array.from({ length: 7 }, (_, i) => {
      const date = time.addDays(ws, i);
      return { date, day: +date.slice(8), inMonth: date >= first && date <= last, weekend: i >= 5, today: date === today, holiday: holidays.nameOf(date) };
    });
    weeks.push({ start: ws, days, lanes: weekLanes(ws, items) });
  }

  const inMonth = items.filter((x) => x.last_date >= first && x.first_date <= last)
    .sort((a, b) => a.first_date.localeCompare(b.first_date) || a.title.localeCompare(b.title));
  const selected = query.termin ? items.find((x) => x.id === String(query.termin)) || null : null;

  return {
    ym, key: monthKey(ym), label: `${MONTHS[ym.m - 1]} ${ym.y}`,
    prev: monthKey(shiftMonth(ym, -1)), next: monthKey(shiftMonth(ym, 1)), current: monthKey(parseMonth('')),
    weekdays: WEEKDAYS, weeks, inMonth, today,
    filter, categories: await categoryChips(), sites: siteChips(tree),
    requestsOpen: bookingsOn() ? await openRequests() : null,
    selected: selected ? await detail(selected, tree) : null,
    holidaysOn: holidays.countries().length > 0,
  };
}

/** Anzeige je Termin: Titel, Farbe, Ort, Belegung, Kennzeichen */
async function decorate(rows, tree) {
  if (!rows.length) return [];
  const eventIds = [...new Set(rows.map((o) => o.event_id))];
  const ext = await eventExtensions.output(eventIds, { publicOnly: false });
  const occExt = await occService.extensions.output(rows.map((o) => o.id), { lang: 'de' });
  const counts = bookingsOn() ? await require('../bookings/bookings.repository').seatCounts(rows.map((o) => o.id)) : {};
  return rows.map((o) => {
    const badges = eventExtensions.listBadges(ext[o.event_id]);
    const colored = badges.find((b) => b.b) || null;
    const nodes = o.allLocationIds.map((id) => tree.byId.get(id)).filter(Boolean);
    const site = nodes.length ? locations.rootOf(nodes[0]) : null;
    const booking = (occExt[o.id] || {}).booking || null;
    const c = counts[o.id] || null;
    const mode = booking ? booking.mode : 'none';
    const taken = c ? c.taken : null;
    const full = !!(c && o.capacity && mode !== 'external' && mode !== 'none' && c.taken >= o.capacity);
    return {
      id: o.id, event_id: o.event_id, title: o.event_title, status: o.status,
      first_date: o.first_date, last_date: o.last_date || o.first_date,
      draft: o.status === 'draft' || o.event_status !== 'published',
      cancelled: o.status === 'cancelled',
      past: occService.isPast(o),
      color: colored ? colored.b : null, badges,
      site: site ? site.name : null,
      locations: nodes.map((n) => locations.pathText(n)),
      sessions: o.sessions, timezone: o.timezone,
      capacity: o.capacity, waitlist: !!o.waitlist_enabled,
      mode, booking, counts: c, taken, full,
    };
  });
}

/** Angaben neben dem Titel: Standort · belegt/Plätze · n angefragt · n Warteliste · System */
function infoLabel(x) {
  const parts = [];
  if (x.site) parts.push(x.site);
  if (x.counts && !x.cancelled && (x.mode === 'direct' || x.mode === 'request')) {
    parts.push(x.capacity ? `${x.taken}/${x.capacity}` : `${x.taken} belegt`);
    if (x.counts.requested) parts.push(`${x.counts.requested} angefragt`);
    if (x.counts.waitlisted) parts.push(`${x.counts.waitlisted} Warteliste`);
  }
  if (x.mode === 'external') parts.push((x.booking.system && x.booking.system.name) || 'extern');
  return parts.join(' · ');
}

/** Text eines Balkens: [Entwurf · ][Abgesagt · ]Titel · Angaben */
function barLabel(x) {
  return [x.draft ? 'Entwurf' : '', x.cancelled ? 'Abgesagt' : '', x.title, infoLabel(x)].filter(Boolean).join(' · ');
}

/** Offene Anfragen (Buchungen mit Status „angefragt“, alle Termine) */
async function openRequests() {
  const counts = await require('../bookings/bookings.repository').countByStatus();
  return counts.requested || 0;
}

/** Details zum gewählten Termin, mit Buchungen */
async function detail(x, tree) {
  const out = { ...x, closes_at: x.booking ? x.booking.closes_at : null, bookings: null, modeLabel: null };
  if (bookingsOn()) {
    const settings = require('../bookings/bookings.settings');
    out.modeLabel = settings.MODES[x.mode] || null;
    if (x.mode === 'external' && x.booking.system) out.modeLabel += `: ${x.booking.system.name || x.booking.system.label}`;
    const service = require('../bookings/bookings.service');
    out.bookingStatuses = service.STATUSES;
    out.bookings = (await require('../bookings/bookings.repository').list({ occurrenceId: x.id, limit: 200 }))
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  }
  return out;
}

module.exports = { MONTHS, WEEKDAYS, parseMonth, weekLanes, month, barLabel, infoLabel };
