// Richtpreise für Räume, ohne Datenbank
const time = require('../../lib/time');

/** '1.200,50', '1200.50', '80' → Cent; leer → null; ungültig → undefined */
function parseMoney(value) {
  let s = String(value == null ? '' : value).replace(/[\s€]/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(s)) return undefined;
  return Math.round(Number(s) * 100);
}

const moneyInput = (cents) => (cents == null ? '' : (cents / 100).toFixed(2).replace('.', ','));

/**
 * Richtpreis in Cent oder null (auf Anfrage).
 * Ein Tag mit Uhrzeit: angefangene halbe Stunden × Stundenpreis, höchstens der Tagespreis. Sonst Tage × Tagespreis.
 */
function estimate(p, span) {
  const day = p.price_day_cents;
  const hour = p.price_hour_cents;
  if (span.first_date === span.last_date && span.start_time && span.end_time && hour != null) {
    const min = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    const byHour = Math.round((Math.ceil((min(span.end_time) - min(span.start_time)) / 30) / 2) * hour);
    return day != null ? Math.min(byHour, day) : byHour;
  }
  if (day == null) return null;
  const sum = (time.daysBetween(span.first_date, span.last_date) + 1) * day;
  return sum <= 999999999 ? sum : null; // mehr lässt sich als Preis nicht eintragen
}

module.exports = { parseMoney, moneyInput, estimate };
