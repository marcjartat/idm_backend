// Datum und Uhrzeit für Termine. Gespeichert werden lokale Daten und Zeiten in der Zeitzone
// des Termins ('YYYY-MM-DD', 'HH:MM'); UTC wird nur abgeleitet (Sortieren, Fristen, API).
// Ohne Bibliothek: Zeitzonen-Versatz über Intl (Node kennt alle IANA-Zonen).

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DE_DATE_RE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;
const TIME_RE = /^(\d{1,2})[:.](\d{2})$/;

function validDate(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const pad = (n) => String(n).padStart(2, '0');

/** '2026-12-12' oder '12.12.2026' → '2026-12-12'; ungültig → null */
function parseDate(value) {
  const s = String(value == null ? '' : value).trim();
  let m = DATE_RE.exec(s);
  if (m && validDate(+m[1], +m[2], +m[3])) return s;
  m = DE_DATE_RE.exec(s);
  if (m && validDate(+m[3], +m[2], +m[1])) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  return null;
}

/** '9:00', '09.00', '09:00:00' → '09:00'; ungültig → null */
function parseTime(value) {
  let s = String(value == null ? '' : value).trim();
  if (/^\d{1,2}:\d{2}:\d{2}$/.test(s)) s = s.slice(0, -3); // Sekunden aus der DB
  const m = TIME_RE.exec(s);
  if (!m || +m[1] > 23 || +m[2] > 59) return null;
  return `${pad(m[1])}:${m[2]}`;
}

/** Tage zwischen zwei Daten (b - a) */
function daysBetween(a, b) {
  const [ya, ma, da] = a.split('-').map(Number);
  const [yb, mb, db] = b.split('-').map(Number);
  return Math.round((Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / 86400000);
}

function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/** Versatz der Zeitzone gegenüber UTC zum Zeitpunkt ms, in Millisekunden */
function offsetMs(ms, tz) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Lokales Datum + Uhrzeit in einer Zeitzone → Date (UTC). time leer = 00:00 */
function localToUtc(date, time, tz) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = (time || '00:00').split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let ms = guess - offsetMs(guess, tz);
  // Um Sommerzeitwechsel herum ein zweites Mal korrigieren
  const second = guess - offsetMs(ms, tz);
  if (second !== ms) ms = second;
  return new Date(ms);
}

/** Heutiges Datum in einer Zeitzone, 'YYYY-MM-DD' */
function todayIn(tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

const WEEKDAYS = ['So.', 'Mo.', 'Di.', 'Mi.', 'Do.', 'Fr.', 'Sa.'];

// Andere Sprachen über Intl; i18n erst bei Bedarf laden (lib/i18n braucht die Datenbank)
const i18n = () => require('./i18n');
const isMain = (lang) => !lang || lang === 'de';
const utc = (date) => { const [y, m, d] = date.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const dateFormats = {};
function dateFormat(lang, weekday) {
  const k = lang + (weekday ? 'w' : '');
  return (dateFormats[k] ||= new Intl.DateTimeFormat(i18n().locale(lang), {
    timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric', ...(weekday ? { weekday: 'short' } : {}),
  }));
}

/** '2026-12-12' → '12.12.2026'; mit weekday: 'Sa., 12.12.2026'; lang: andere Sprache (z. B. en: 'Sat, 12/12/2026') */
function formatDate(date, { weekday = false, lang = null } = {}) {
  if (!date) return '';
  if (!isMain(lang)) return dateFormat(lang, weekday).format(utc(date));
  const [y, m, d] = date.split('-').map(Number);
  const s = `${pad(d)}.${pad(m)}.${y}`;
  return weekday ? `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}, ${s}` : s;
}

/** Zeitraum eines Termins: '12.12.2026' oder '12.12.–14.12.2026' oder '30.12.2026–02.01.2027' */
function formatDateRange(first, last, lang = null) {
  if (!first) return '';
  if (!last || first === last) return formatDate(first, { weekday: true, lang });
  if (!isMain(lang)) return `${formatDate(first, { lang })} – ${formatDate(last, { lang })}`;
  const [y1, m1, d1] = first.split('-');
  return first.slice(0, 4) === last.slice(0, 4) ? `${d1}.${m1}.–${formatDate(last)}` : `${formatDate(first)}–${formatDate(last)}`;
}

/** Endet ein Zeitblock am Folgetag? Ja, wenn die Endzeit vor der Beginnzeit liegt (z. B. 20:00–05:00). */
const endsNextDay = (s) => s.time_mode === 'timed' && !!s.start_time && !!s.end_time && s.end_time < s.start_time;

/** Letzter Kalendertag eines Zeitblocks */
const sessionEndDate = (s) => (endsNextDay(s) ? addDays(s.session_date, 1) : s.session_date);

/** Uhrzeit eines Tags: '09:00–16:00', '20:00 – Sa., 05:00' (endet am Folgetag), 'ganztägig', 'Zeit folgt' */
function formatSessionTime(s, lang = null) {
  const t = (key, vars) => i18n().t(lang || 'de', key, vars);
  if (s.time_mode === 'all_day') return t('time.all_day');
  if (s.time_mode === 'tba') return t('time.tba');
  if (endsNextDay(s) && s.session_date) {
    const [y, m, d] = s.session_date.split('-').map(Number);
    const next = new Date(Date.UTC(y, m - 1, d + 1));
    const wd = isMain(lang) ? WEEKDAYS[next.getUTCDay()] : new Intl.DateTimeFormat(i18n().locale(lang), { timeZone: 'UTC', weekday: 'short' }).format(next);
    return `${s.start_time} – ${wd}, ${s.end_time}`;
  }
  return s.end_time ? `${s.start_time}–${s.end_time}` : t('time.from', { time: s.start_time });
}

/** Zeitpunkt in einer Zeitzone, z. B. 'Sa., 12.12.2026, 09:00' */
function formatInZone(d, tz, lang = null) {
  if (!d) return '';
  return new Date(d).toLocaleString(isMain(lang) ? 'de-AT' : i18n().locale(lang), {
    timeZone: tz, weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

module.exports = {
  formatInZone,
  parseDate, parseTime, daysBetween, addDays, localToUtc, todayIn,
  formatDate, formatDateRange, formatSessionTime, endsNextDay, sessionEndDate,
};
