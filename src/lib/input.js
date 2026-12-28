/** Getrimmter Text oder null, wenn leer. Zeilenumbrüche einheitlich als \n (Browser senden \r\n). */
function text(value) {
  if (value == null) return null;
  const s = String(value).replace(/\r\n?/g, '\n').trim();
  return s === '' ? null : s;
}

/**
 * Ganzzahl aus einem Formularfeld. Leer ergibt null.
 * Gibt { value, error } zurück.
 */
function int(value, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const s = text(value);
  if (s === null) return { value: null, error: null };
  if (!/^\d+$/.test(s)) return { value: null, error: 'Bitte eine ganze Zahl eingeben.' };
  const n = Number(s);
  if (n < min || n > max) return { value: null, error: `Erlaubt sind Werte von ${min} bis ${max}.` };
  return { value: n, error: null };
}

/** Zahl über 0 mit höchstens zwei Nachkommastellen, Komma oder Punkt. Leer ergibt null. → { value, error } */
function decimal(value, { max = 1000000 } = {}) {
  const s = text(value);
  if (s === null) return { value: null, error: null };
  const n = Number(s.replace(',', '.'));
  if (!/^\d+([.,]\d{1,2})?$/.test(s) || n <= 0 || n > max) return { value: null, error: `Bitte eine Zahl wie 12,5 angeben, höchstens ${max}.` };
  return { value: n, error: null };
}

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 180)
    .replace(/-+$/g, '');
}

/** Technischer Schlüssel aus einer Bezeichnung, z. B. „Gäste-Anzahl“ → gaeste_anzahl. */
function toKey(value) {
  return slugify(value).replace(/-/g, '_').replace(/^[0-9_]+/, '').slice(0, 64).replace(/_+$/, '');
}

const KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * Prüft Höchstlängen (in Zeichen) und gibt Fehlermeldungen je Feld zurück.
 * values: { feld: wert }, limits: { feld: maxLänge }
 */
function lengthErrors(values, limits) {
  const errors = {};
  for (const [field, max] of Object.entries(limits)) {
    const v = values[field];
    if (v != null && String(v).length > max) errors[field] = `Höchstens ${max} Zeichen.`;
  }
  return errors;
}

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

module.exports = { text, int, decimal, slugify, toKey, lengthErrors, SLUG_RE, KEY_RE };
