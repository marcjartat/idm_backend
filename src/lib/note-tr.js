// Übersetzungen kurzer Hinweise, die als JSON an der Zeile stehen (Spalte note_tr: { "en": "…", "it": "…" }),
// z. B. Titel der Tage eines Termins oder Hinweise an Preisen. Deutsch steht in der Spalte selbst.
const i18n = require('./i18n');
const { text } = require('./input');

/** Gespeicherter Wert (JSON-Text, Objekt oder null) → { lang: Text } */
function parse(v) {
  if (!v) return {};
  if (typeof v === 'string') {
    try { return parse(JSON.parse(v)); } catch (err) { return {}; }
  }
  return typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, t]) => typeof t === 'string' && t)) : {};
}

/**
 * Übersetzungen aus dem Formular. name(lang) → Feldname. Ohne deutschen Text keine Übersetzungen.
 * → { json: Text für die Spalte oder null, values: { lang: Text }, error: Meldung oder null }
 */
function read(body, name, { base = null, max = 500 } = {}) {
  const values = {};
  let error = null;
  for (const l of i18n.others()) {
    const v = text(body[name(l)]);
    if (!v) continue;
    if (v.length > max) error = `Übersetzung (${l.toUpperCase()}): höchstens ${max} Zeichen.`;
    values[l] = v;
  }
  if (!base) return { json: null, values, error: null };
  return { json: Object.keys(values).length ? JSON.stringify(values) : null, values, error };
}

/** Für die Ausgabe: { text, fallback } – fallback true, wenn es eine Übersetzung bräuchte, aber Deutsch kommt */
function pick(base, tr, lang) {
  lang = i18n.pick(lang);
  if (!base || lang === i18n.MAIN) return { text: base || null, fallback: false };
  const t = parse(tr)[lang];
  return t ? { text: t, fallback: false } : { text: base, fallback: true };
}

/** Als JSON-Text für INSERT/UPDATE (mysql2 liefert JSON-Spalten als Objekt) */
const toJson = (v) => {
  const o = parse(v);
  return Object.keys(o).length ? JSON.stringify(o) : null;
};

module.exports = { parse, read, pick, toJson };
