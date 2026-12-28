// Maße eines Orts: eigene Angaben, sonst Werte eines Moduls (berechnet aus dem Raumplan).
const i18n = require('../../lib/i18n');

const number = (n, digits = 1, lang = i18n.MAIN) => new Intl.NumberFormat(i18n.locale(lang), { maximumFractionDigits: digits }).format(n);
const round = (n, digits) => (n == null ? null : Number(Number(n).toFixed(digits)));

// Anbieter berechneter Maße: async () → Map Ort → { area_sqm, length_m, width_m }
let provider = async () => new Map();
const registerEstimates = (fn) => { provider = fn; };
const estimates = () => provider();

/** row: Ort mit eigenen Spalten; est: berechnet oder null → { area_sqm, length_m, width_m, height_m, area_estimated, size_estimated } oder null */
function of(row, est) {
  const own = (k) => (row[k] == null ? null : Number(row[k]));
  const size = own('length_m') != null && own('width_m') != null;
  const l = size ? own('length_m') : est && round(est.length_m, 1);
  const w = size ? own('width_m') : est && round(est.width_m, 1);
  let area = own('area_sqm');
  const areaEstimated = area == null;
  if (areaEstimated) area = est ? round(est.area_sqm, est.area_sqm < 100 ? 1 : 0) : size ? round(l * w, 1) : null;
  if (area == null && !l && own('height_m') == null) return null;
  return { area_sqm: area, length_m: l || null, width_m: w || null, height_m: own('height_m'), area_estimated: area != null && areaEstimated, size_estimated: !!l && !size };
}

/** Mehrere Räume zusammen: nur die Fläche, wenn sie von allen bekannt ist */
function sum(list) {
  if (!list.length || list.some((d) => !d || d.area_sqm == null)) return null;
  return { area_sqm: round(list.reduce((s, d) => s + d.area_sqm, 0), 1), length_m: null, width_m: null, height_m: null, area_estimated: list.some((d) => d.area_estimated), size_estimated: false };
}

/** 'ca. 677 m² (38,1 × 17,8 m), Höhe 9 m' */
function text(d, lang = i18n.MAIN) {
  if (!d) return '';
  const about = (s, estimated) => (estimated ? i18n.t(lang, 'dim.about', { value: s }) : s);
  const n = (x, digits) => number(x, digits, lang);
  const size = d.length_m && d.width_m ? `${n(d.length_m, 2)} × ${n(d.width_m, 2)} m` : '';
  const area = d.area_sqm != null ? about(`${n(d.area_sqm, 2)} m²`, d.area_estimated) : '';
  const main = area && size ? `${area} (${about(size, d.size_estimated && !d.area_estimated)})` : area || about(size, d.size_estimated && !!size);
  return [main, d.height_m != null ? i18n.t(lang, 'dim.height', { value: `${n(d.height_m, 2)} m` }) : ''].filter(Boolean).join(', ');
}

module.exports = { number, registerEstimates, estimates, of, sum, text };
