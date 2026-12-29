// Preis für einen frei gewählten Zeitraum (Räume, später freie Uhrzeiten). Reine Funktionen ohne Datenbank.
//
// Grundregel wie bei den Terminen (pricing.calc.js): Gelten mehrere Zeilen einer Preisgruppe, gewinnt die günstigste.
//   day     jeder Tag für sich: Am Samstag kann ein anderer Preis gelten als am Freitag
//   person  wie day, mal Personen
//   hour    nur an einem Tag mit Beginn und Ende, je angefangene halbe Stunde: Abends kann ein anderer Preis gelten
//   flat    einmal für die ganze Buchung; die Bedingungen müssen an allen Tagen zutreffen
// Berechnet wird jede dieser Möglichkeiten, die billigste zählt. Lässt sich ein Tag nicht berechnen, fällt die Möglichkeit weg.
const time = require('../../lib/time');
const calc = require('./pricing.calc');

const UNITS = ['hour', 'day', 'flat', 'person'];
const MAX_CENTS = 999999999; // mehr lässt sich als Preis nicht eintragen
const DAY = 1440;

const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const weekday = (date) => String(new Date(`${date}T12:00:00Z`).getUTCDay() || 7);

/** Zeitraum aufbereiten. span: { first_date, start_time, last_date, end_time, persons } */
function prepare(span) {
  const n = time.daysBetween(span.first_date, span.last_date) + 1;
  const from = span.start_time ? minutes(span.start_time) : 0;
  const until = span.end_time ? minutes(span.end_time) : DAY;
  const days = [];
  for (let i = 0; i < n; i++) days.push({ date: time.addDays(span.first_date, i), from: i === 0 ? from : 0, until: i === n - 1 ? until : DAY });
  return { days, hours: ((n - 1) * DAY + until - from) / 60, hourly: n === 1 && !!span.start_time && !!span.end_time, persons: span.persons || null };
}

/** Bedingungen, die für die ganze Buchung gelten: Buchungszeitraum und Dauer */
function wholeMatches(r, s, today) {
  if (r.booking_from && today < r.booking_from) return false;
  const until = calc.bookableUntil(r, { firstDate: s.days[0].date });
  if (until && today > until) return false;
  const length = r.length_unit === 'day' ? s.days.length : s.hours;
  return !(r.length_from != null && length < r.length_from) && !(r.length_until != null && length > r.length_until);
}

/** Bedingungen für einen Tag bzw. ein Stück davon: Saison, Wochentag, Uhrzeit */
function partMatches(r, part) {
  if (r.date_from && part.date < r.date_from) return false;
  if (r.date_until && part.date > r.date_until) return false;
  if (r.weekdays && !r.weekdays.includes(weekday(part.date))) return false;
  if (r.time_from && part.from < minutes(r.time_from)) return false;
  return !(r.time_until && part.until > minutes(r.time_until));
}

/** Teile mit der jeweils günstigsten Zeile belegen → [{ row, quantity, total }] oder null, wenn ein Teil ohne Preis bleibt */
function cover(parts, rows, amount, step) {
  const sum = new Map();
  for (const p of parts) {
    const hit = rows.filter((r) => partMatches(r, p)).reduce((a, r) => (!a || amount(r) < amount(a) ? r : a), null);
    if (!hit) return null;
    sum.set(hit, (sum.get(hit) || 0) + step(hit));
  }
  return [...sum].map(([row, quantity]) => ({ row, quantity, total: Math.round(row.amount_cents * quantity) }));
}

const totalOf = (lines) => lines.reduce((s, l) => s + l.total, 0);

/** Günstigste Möglichkeit für Zeilen einer Preisgruppe → { total, lines } oder null */
function best(rows, s, today) {
  const usable = rows.filter((r) => wholeMatches(r, s, today));
  const of = (...units) => usable.filter((r) => units.includes(r.unit) && (r.unit !== 'person' || s.persons));
  const options = of('flat').filter((r) => s.days.every((d) => partMatches(r, d))).map((row) => [{ row, quantity: 1, total: row.amount_cents }]);
  const perDay = (r) => (r.unit === 'person' ? s.persons : 1);
  options.push(cover(s.days, of('day', 'person'), (r) => r.amount_cents * perDay(r), perDay));
  if (s.hourly) {
    const [{ date, from, until }] = s.days;
    const parts = [];
    for (let t = from; t < until; t += 30) parts.push({ date, from: t, until: Math.min(t + 30, until) });
    options.push(cover(parts, of('hour'), (r) => r.amount_cents, () => 0.5));
  }
  const lines = options.filter((o) => o && totalOf(o) <= MAX_CENTS).reduce((a, o) => (!a || totalOf(o) < totalOf(a) ? o : a), null);
  return lines ? { total: totalOf(lines), lines } : null;
}

/**
 * Preis je Preisgruppe für einen Zeitraum, in der Reihenfolge der Gruppen. rows: Preiszeilen mit group_slug, group_label, group_sort
 * → { groups: [{ group_id, key, label, total, lines: [{ row, quantity, total }] }], needsPersons: ohne Personenzahl fehlt ein Preis }
 */
function quote(rows, span, { today, publicOnly = false }) {
  const s = prepare(span);
  const list = rows.filter((r) => !publicOnly || r.is_public);
  const ids = [...new Set([...list].sort((a, b) => a.group_sort - b.group_sort || a.group_label.localeCompare(b.group_label)).map((r) => r.price_group_id))];
  const groups = ids.map((id) => {
    const mine = list.filter((r) => r.price_group_id === id);
    const hit = best(mine, s, today);
    return hit && { group_id: id, key: mine[0].group_slug, label: mine[0].group_label, ...hit };
  }).filter(Boolean);
  return { groups, needsPersons: !s.persons && list.some((r) => r.unit === 'person') };
}

module.exports = { UNITS, quote, prepare };
