// Zeitraum aus einem Formular bzw. der API: Tag(e) und Uhrzeiten, für Räume und Leihgegenstände
const config = require('../config');
const i18n = require('./i18n');
const time = require('./time');
const { text } = require('./input');

/** first_date, last_date, start_time, end_time lesen → { v, errors }. admin: Vergangenes erlaubt */
function read(body, { lang = i18n.MAIN, admin = false } = {}) {
  const T = (key) => i18n.t(lang, key);
  const errors = {};
  const v = {};
  v.first_date = time.parseDate(body.first_date);
  v.last_date = text(body.last_date) ? time.parseDate(body.last_date) : v.first_date;
  if (!v.first_date) errors.first_date = T('room.err.date');
  if (text(body.last_date) && !v.last_date) errors.last_date = T('room.err.date');
  for (const f of ['start_time', 'end_time']) {
    v[f] = text(body[f]) ? time.parseTime(body[f]) : null;
    if (text(body[f]) && !v[f]) errors[f] = T('room.err.time');
  }
  if (v.first_date && v.last_date) {
    if (!admin && v.first_date < time.todayIn(config.timezone)) errors.first_date = T('room.err.past');
    if (v.last_date < v.first_date) errors.last_date = T('room.err.order');
    else if (time.daysBetween(v.first_date, v.last_date) > 366) errors.last_date = T('room.err.too_long');
    else if (v.last_date === v.first_date && v.end_time && v.end_time <= (v.start_time || '00:00')) errors.end_time = T('room.err.order_time');
  }
  return { v, errors };
}

/** In Worten: 'Sa., 12.12.2026, 09:00–17:00' oder 'Fr., 11.12.2026, 18:00 – So., 13.12.2026' */
function toText(r, lang = i18n.MAIN) {
  const day = (d) => time.formatDate(d, { weekday: true, lang });
  if (!r.start_time && !r.end_time) return `${time.formatDateRange(r.first_date, r.last_date, lang)}, ${i18n.t(lang, 'time.all_day')}`;
  if (r.first_date === r.last_date) return `${day(r.first_date)}, ${r.start_time || '00:00'}–${r.end_time || '24:00'}`;
  return `${day(r.first_date)}${r.start_time ? `, ${r.start_time}` : ''} – ${day(r.last_date)}${r.end_time ? `, ${r.end_time}` : ''}`;
}

/** Dauer für die Preise → { days, hours (null ohne Uhrzeiten) } */
function lengthOf(v) {
  const m = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const days = time.daysBetween(v.first_date, v.last_date) + 1;
  return { days, hours: v.start_time && v.end_time ? ((days - 1) * 1440 + m(v.end_time) - m(v.start_time)) / 60 : null };
}

/** { from, to } in ms */
const period = (v, timezone) => ({
  from: time.localToUtc(v.first_date, v.start_time, timezone).getTime(),
  to: v.end_time ? time.localToUtc(v.last_date, v.end_time, timezone).getTime() : time.localToUtc(time.addDays(v.last_date, 1), null, timezone).getTime(),
});

module.exports = { read, text: toText, lengthOf, period };
