// Gesetzliche Feiertage je Land, ohne externe Daten: feste Tage plus Tage relativ zu Ostern.
// Nur landesweite Feiertage (bei DE keine Feiertage einzelner Bundesländer).
// Welche Länder gelten, steht in HOLIDAYS (.env), z. B. AT oder AT,DE; leer = keine Feiertage.

const COUNTRIES = {
  AT: {
    fixed: {
      '01-01': 'Neujahr', '01-06': 'Heilige Drei Könige', '05-01': 'Staatsfeiertag', '08-15': 'Mariä Himmelfahrt',
      '10-26': 'Nationalfeiertag', '11-01': 'Allerheiligen', '12-08': 'Mariä Empfängnis', '12-25': 'Christtag', '12-26': 'Stefanitag',
    },
    easter: { 1: 'Ostermontag', 39: 'Christi Himmelfahrt', 50: 'Pfingstmontag', 60: 'Fronleichnam' },
  },
  DE: {
    fixed: {
      '01-01': 'Neujahr', '05-01': 'Tag der Arbeit', '10-03': 'Tag der Deutschen Einheit',
      '12-25': '1. Weihnachtstag', '12-26': '2. Weihnachtstag',
    },
    easter: { '-2': 'Karfreitag', 1: 'Ostermontag', 39: 'Christi Himmelfahrt', 50: 'Pfingstmontag' },
  },
};

const pad = (n) => String(n).padStart(2, '0');

/** Ostersonntag (gregorianisch, Gauß/Meeus) → 'YYYY-MM-DD' */
function easterSunday(y) {
  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${y}-${pad(month)}-${pad(day)}`;
}

function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/** Länder aus der Einstellung, nur bekannte */
function countries(setting = require('../config').holidays) {
  return [...new Set(String(setting || '').split(',').map((s) => s.trim().toUpperCase()).filter((c) => COUNTRIES[c]))];
}

const cache = new Map();

/** Feiertage eines Jahres → Map 'YYYY-MM-DD' → Name (bei mehreren Ländern mit gleichem Tag der erste Name) */
function forYear(year, list = countries()) {
  const key = `${year}:${list.join(',')}`;
  if (cache.has(key)) return cache.get(key);
  const out = new Map();
  const easter = easterSunday(year);
  for (const c of list) {
    const def = COUNTRIES[c];
    for (const [md, name] of Object.entries(def.fixed)) if (!out.has(`${year}-${md}`)) out.set(`${year}-${md}`, name);
    for (const [off, name] of Object.entries(def.easter)) {
      const d = addDays(easter, Number(off));
      if (!out.has(d)) out.set(d, name);
    }
  }
  cache.set(key, out);
  return out;
}

/** Name des Feiertags an einem Tag oder null */
function nameOf(date, list = countries()) {
  if (!list.length || !date) return null;
  return forYear(Number(date.slice(0, 4)), list).get(date) || null;
}

module.exports = { COUNTRIES, countries, easterSunday, forYear, nameOf };
