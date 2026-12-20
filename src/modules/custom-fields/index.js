const path = require('path');
const modules = require('../../lib/modules');
const targets = require('./targets');
const routes = require('./fields.routes');
const { makeExtension, makeChildExtension } = require('./fields.service');

const IDENT_RE = /^[a-z][a-z0-9_]{0,63}$/;

// Optionales Modul: zusätzliche Inhaltsfelder für beliebige Entitäten (z. B. Zielgruppe bei
// Veranstaltungen). Felder werden einmal pro Instanz und Entität festgelegt. Welche Entitäten
// mitmachen, geben deren Module über fieldTarget an (siehe targets.js).
module.exports = {
  name: 'custom-fields',
  label: 'Inhaltsfelder',
  description: 'Zusätzliche Felder für Veranstaltungen und andere Entitäten, z. B. Zielgruppe oder Voraussetzungen.',
  optional: true,
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    // Verwaltungsseiten als Bereich für die Rechte (lib/access.js)
    require('../../lib/access').registerArea({ key: 'custom-fields', label: 'Inhaltsfelder', prefixes: ['/admin/fields'], module: 'custom-fields' });
    // Arbeitsdaten löschen (lib/reset): übersetzte Feldwerte der gelöschten Veranstaltungen
    const reset = require('../../lib/reset');
    reset.registerPart({
      key: 'event-field-translations', label: 'Übersetzte Werte der Inhaltsfelder von Veranstaltungen', order: 31,
      count: reset.count("SELECT COUNT(*) AS n FROM field_value_translations WHERE entity_type = 'event'"),
      async run(conn) { await conn.query("DELETE FROM field_value_translations WHERE entity_type = 'event'"); },
    });
    // Inhaltsfelder der Veranstaltung als Platzhalter in Nachrichten ({{feld_<schlüssel>}})
    require('../messages/render').registerPlaceholders(require('./fields.service').mailPlaceholders);
    for (const target of targets.collect()) {
      // Aus, wenn dieses Modul oder das Zielmodul ausgeschaltet ist. Werte bleiben gespeichert.
      const isEnabled = () => modules.isEnabled('custom-fields') && modules.isEnabled(target.module);
      target.extend(makeExtension(target, isEnabled));
      // Erbende Einträge (z. B. Termine) mit eigener Wertetabelle für abweichende Werte
      const ch = target.children;
      if (ch && ch.table) {
        if (!IDENT_RE.test(ch.table) || !IDENT_RE.test(ch.fk) || typeof ch.extend !== 'function' || typeof ch.parentIds !== 'function')
          throw new Error(`Ungültige children in fieldTarget ${target.type}`);
        ch.extend(makeChildExtension(target, isEnabled));
      }
    }
    // Inhaltsfelder der Veranstaltungen als Spalten in Berichten (Modul reports)
    require('./fields.reports').register();
    app.use('/admin/fields', modules.gate('custom-fields', routes.admin));
    app.locals.nav.push({ href: '/admin/fields', label: 'Inhaltsfelder', order: 20, group: 'content', module: 'custom-fields' });
  },
};
