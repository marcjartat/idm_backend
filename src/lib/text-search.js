// Volltextsuche in kurzen Texten der Verwaltung, ohne Datenbank. Gedacht für „Ich sehe einen Satz auf der Webseite, wo steht er?“:
// Formatierung, Groß- und Kleinschreibung, Akzente, Anführungszeichen und Zeilenumbrüche spielen keine Rolle.
// Treffer: die ganze Wortfolge oder alle Wörter im selben Text. Gibt es keinen, ähnliche Texte (die meisten Wörter),
// weil auf der Webseite statt eines Platzhalters wie {deadline} ein Datum steht.
const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", shy: '' };
const MAX_QUERY = 500;

/** HTML → lesbarer Text in einer Zeile */
function plain(html) {
  return String(html || '')
    .replace(/<(\/?(p|div|li|ul|ol|h[1-6]|blockquote|tr|td|th)|br)\b[^>]*>/gi, ' ').replace(/<[^>]*>/g, '')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
      if (e[0] !== '#') return e.toLowerCase() in ENTITIES ? ENTITIES[e.toLowerCase()] : m;
      const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }).replace(/\s+/g, ' ').trim();
}

const foldChar = (c) => c.normalize('NFD').replace(/[\u0300-\u036f\u00ad\u200b]/g, '').toLowerCase()
  .replace(/ß/g, 'ss').replace(/[„“”«»‟]/g, '"').replace(/[‚‘’´`]/g, "'").replace(/[–—]/g, '-').replace(/\s/g, ' ');

/** Vereinheitlichter Text, map[i] = Stelle im Original */
function fold(s) {
  let out = '';
  const map = [];
  for (let i = 0; i < s.length; i++) for (const c of foldChar(s[i])) { out += c; map.push(i); }
  return { out, map };
}

/** Suchtext vorbereiten → null, wenn leer */
function query(raw) {
  const phrase = fold(plain(String(raw || '').slice(0, MAX_QUERY).replace(/</g, '&lt;'))).out.trim();
  const words = [...new Set(phrase.split(' ').map((w) => w.replace(/^["'(.,;:!?]+|["').,;:!?]+$/g, '')).filter(Boolean))];
  return words.length ? { phrase, words } : null;
}

/** Ausschnitt um den ersten Treffer → [{ text, hit }] */
function snippet(text, map, ranges, radius = 90) {
  const merged = [];
  for (const [a, b] of ranges.map(([x, y]) => [map[x], map[y - 1] + 1]).sort((p, q) => p[0] - q[0])) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b); else merged.push([a, b]);
  }
  let from = Math.max(0, merged[0][0] - radius);
  let to = Math.min(text.length, Math.max(merged[0][1], merged[0][0] + radius) + radius);
  if (from > 0) from = text.indexOf(' ', from) + 1 || from;
  if (from > merged[0][0]) from = merged[0][0];
  if (to < text.length) to = Math.max(text.lastIndexOf(' ', to), merged[0][1]);
  const parts = [];
  let pos = from;
  for (const [a, b] of merged) {
    if (a >= to) break;
    if (a > pos) parts.push({ text: text.slice(pos, a), hit: false });
    parts.push({ text: text.slice(a, Math.min(b, to)), hit: true });
    pos = Math.min(b, to);
  }
  if (pos < to) parts.push({ text: text.slice(pos, to), hit: false });
  if (from > 0) parts.unshift({ text: '… ', hit: false });
  if (to < text.length) parts.push({ text: ' …', hit: false });
  return parts;
}

/** Einen Text prüfen → { score: 3 Wortfolge | 2 alle Wörter | 0–1 Anteil der Wörter, parts } oder null */
function match(q, text) {
  const { out, map } = fold(text);
  const at = out.indexOf(q.phrase);
  if (at >= 0) return { score: 3, parts: snippet(text, map, [[at, at + q.phrase.length]]) };
  const found = q.words.map((w) => [w, out.indexOf(w)]).filter(([, i]) => i >= 0);
  if (!found.length) return null;
  // Lange Wörter sagen mehr als „der“ oder „ist“
  const weight = (words) => words.reduce((s, w) => s + w.length, 0);
  return { score: found.length === q.words.length ? 2 : weight(found.map(([w]) => w)) / weight(q.words), parts: snippet(text, map, found.map(([w, i]) => [i, i + w.length])) };
}

/**
 * items: [{ …, fields: [{ label, lang, text, html }] }] → { hits: [{ item, matches: [{ label, lang, parts }] }], similar: ob nur ähnliche }
 * Beste zuerst, sonst in der Reihenfolge der items.
 */
function search(raw, items) {
  const q = query(raw);
  if (!q) return { hits: [], similar: false };
  const all = items.map((item) => {
    const matches = item.fields.filter((f) => f.text).map((f) => ({ label: f.label, lang: f.lang || null, ...match(q, f.html ? plain(f.text) : String(f.text).replace(/\s+/g, ' ')) })).filter((m) => m.score);
    return { item, matches, score: Math.max(0, ...matches.map((m) => m.score)) };
  });
  const take = (min) => all.filter((x) => x.score >= min).sort((a, b) => b.score - a.score).map((x) => ({ ...x, matches: x.matches.filter((m) => m.score >= min) }));
  const exact = take(2);
  if (exact.length || q.words.length < 3) return { hits: exact, similar: false };
  return { hits: take(0.6), similar: true };
}

module.exports = { search, plain };
