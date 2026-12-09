// Länder nach ISO 3166-1 alpha-2, Namen auf Deutsch aus Intl (keine eigene Übersetzungsliste nötig).
const CODES = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
  'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
  'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT ' +
  'MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
  'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG ' +
  'UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'
).split(' ');

const names = new Intl.DisplayNames(['de'], { type: 'region' });
const byLang = { de: names };
const namesIn = (lang) => (byLang[lang] ||= new Intl.DisplayNames([lang || 'de', 'de'], { type: 'region' }));
const collator = new Intl.Collator('de');
const ALL = CODES.map((code) => ({ value: code, label: names.of(code) })).sort((a, b) => collator.compare(a.label, b.label));

const isCountry = (code) => CODES.includes(code);
/** Name in einer Sprache (Standard Deutsch); unbekannte Codes kommen unverändert zurück */
const nameOf = (code, lang = 'de') => (code && isCountry(code) ? namesIn(lang).of(code) : code || '');

const allIn = {};
/** Alle Länder, nach dem Namen in einer Sprache sortiert */
function allOf(lang) {
  if (!lang || lang === 'de') return ALL;
  if (!allIn[lang]) {
    const coll = new Intl.Collator(lang);
    allIn[lang] = CODES.map((code) => ({ value: code, label: namesIn(lang).of(code) })).sort((a, b) => coll.compare(a.label, b.label));
  }
  return allIn[lang];
}

/** Auswahlliste: bevorzugte Länder oben, dann alle (ohne Doppelte); Namen in lang (Standard Deutsch) */
function options(top = [], lang = 'de') {
  const first = top.filter(isCountry).map((code) => ({ value: code, label: nameOf(code, lang) }));
  const rest = allOf(lang).filter((c) => !top.includes(c.value));
  return { top: first, rest };
}

module.exports = { isCountry, nameOf, options };
