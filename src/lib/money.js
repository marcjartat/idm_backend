const config = require('../config');
const i18n = require('./i18n');

/** Betrag in Cent als Text in der eingestellten Währung; lang: Sprache (Standard Deutsch) */
const money = (cents, lang = i18n.MAIN) => i18n.money(cents, config.currency, lang);

module.exports = { money };
