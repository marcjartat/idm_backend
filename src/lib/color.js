// Farben für Badges (Orte, Kategorien, …): Hintergrund plus Textfarbe.
//
// Gespeichert wird #rrggbb in zwei Spalten, z. B. badge_bg und badge_fg.
//   badge_bg NULL        keine eigene Farbe (bei Orten: vom übergeordneten Ort geerbt)
//   badge_fg NULL        Textfarbe automatisch: Schwarz oder Weiß, je nachdem, was besser lesbar ist
// Eine Textfarbe ohne Hintergrund gibt es nicht; beide gehören zusammen.

const HEX_RE = /^#[0-9a-f]{6}$/;
const AUTO_DARK = '#000000';
const AUTO_LIGHT = '#ffffff';
/** WCAG AA für normalen Text. Darunter warnen wir, speichern aber trotzdem. */
const MIN_CONTRAST = 4.5;

/** '#ABC', '#aabbcc' → '#aabbcc'; alles andere → null */
function normalize(value) {
  const s = String(value == null ? '' : value).trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  return HEX_RE.test(s) ? s : null;
}

function luminance(hex) {
  const ch = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

/** Kontrastverhältnis nach WCAG, 1 bis 21 */
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Besser lesbare Textfarbe für einen Hintergrund */
function autoText(bg) {
  return contrast(bg, AUTO_DARK) >= contrast(bg, AUTO_LIGHT) ? AUTO_DARK : AUTO_LIGHT;
}

/**
 * Wirksames Badge aus den gespeicherten Spalten.
 * → { bg, fg, fg_auto, contrast, readable } oder null ohne Farbe
 */
function badge(bg, fg) {
  if (!bg) return null;
  const text = fg || autoText(bg);
  const ratio = contrast(bg, text);
  return { bg, fg: text, fg_auto: !fg, contrast: Math.round(ratio * 10) / 10, readable: ratio >= MIN_CONTRAST };
}

/** Für die API: nur die Farben */
const badgeApi = (b) => (b ? { bg: b.bg, fg: b.fg } : null);

/**
 * Liest das Farbfeld (partials/color.ejs) aus dem Formular.
 *   <name>_on = '1'       eigene Farbe festlegen
 *   <name>_bg             Hintergrund
 *   <name>_fg_mode        'auto' | 'custom'
 *   <name>_fg             Textfarbe bei 'custom'
 * → { values: { bg, fg }, errors }
 */
function readBadge(body, name = 'badge') {
  const errors = {};
  if (body[`${name}_on`] !== '1') return { values: { bg: null, fg: null }, errors };
  const bg = normalize(body[`${name}_bg`]);
  if (!bg) errors[name] = 'Bitte eine Hintergrundfarbe wählen (Format #rrggbb).';
  let fg = null;
  if (body[`${name}_fg_mode`] === 'custom') {
    fg = normalize(body[`${name}_fg`]);
    if (!fg) errors[name] = 'Bitte eine Textfarbe wählen (Format #rrggbb).';
  }
  return { values: { bg, fg }, errors };
}

/** Gespeicherte Spalten → Formularwerte für partials/color.ejs */
function badgeToForm(bg, fg, name = 'badge') {
  return {
    [`${name}_on`]: bg ? '1' : '',
    [`${name}_bg`]: bg || '',
    [`${name}_fg_mode`]: fg ? 'custom' : 'auto',
    [`${name}_fg`]: fg || '',
  };
}

/** Inline-Style für ein Badge. Werte sind geprüftes #rrggbb und damit sicher im Attribut. */
function badgeStyle(b) {
  return b ? `background:${b.bg};color:${b.fg}` : '';
}

module.exports = {
  HEX_RE, MIN_CONTRAST, normalize, contrast, autoText, badge, badgeApi, readBadge, badgeToForm, badgeStyle,
};
