const path = require('path');
const modules = require('../../lib/modules');
const locations = require('../locations');
const targets = require('./targets');
const routes = require('./pricing.routes');
const service = require('./pricing.service');
const { makeExtensions } = require('./pricing.extensions');

// Optionales Modul: Preise. Preisgruppen gelten für die ganze Instanz (z. B. Standard, Partner).
// Eine Preisliste hat eine Preisart (Preise, kostenlos, auf Anfrage) und Preiszeilen:
// Gruppe, Betrag brutto, Einheit, Steuersatz, optional Buchungszeitraum (Frühbucher),
// Terminzeitraum (Saison) und Ort (Raum, Bereich, Online). Gelten mehrere Zeilen einer Gruppe,
// gewinnt die günstigste. Die wirksamen Preise werden erst bei der Ausgabe ermittelt.
//
// Ziele melden sich mit priceTarget an (siehe src/lib/targets.js), zusätzlich zu type/table/fk:
//   settings:   Tabelle mit der Preisart je Eintrag (fk, mode)
//   unitLabels: optionale Bezeichnungen der Einheiten, z. B. { piece: 'pro Person' }
//   children:   Einträge, die die Liste erben und ersetzen können (z. B. Termine):
//     { table, fk, settings, extend, parentKey,
//       contexts(ids)  → { id: { parentId, firstDate, timezone, days, hours, locationIds } }
//       upcoming(parentIds) → [{ id, parentId }] kommende öffentliche Kinder }
//
// Module mit frei gewählten Zeiträumen (Räume) führen ihre Preiszeilen selbst und nutzen von hier Preisgruppen, das
// Lesen der Zeilen (pricing.service), die Zeile im Formular (pricing/_row mit ext.span) und die Berechnung
// (pricing.span.js). Ihre Tabelle melden sie mit usedIn(tabelle) an, damit benutzte Gruppen nicht gelöscht werden.
const IDENT_RE = /^[a-z][a-z0-9_]{0,63}$/;

const extensionsByTarget = new Map();
const lists = [];

module.exports = {
  name: 'pricing',
  label: 'Preise',
  description: 'Preislisten mit Preisgruppen, Frühbucher- und Saisonpreisen, Preisen je Raum oder Online; auch für buchbare Räume.',
  optional: true,
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    // Verwaltungsseiten als Bereich für die Rechte (lib/access.js)
    require('../../lib/access').registerArea({ key: 'pricing', label: 'Preisgruppen', prefixes: ['/admin/price-groups'], module: 'pricing' });
    const isEnabled = () => modules.isEnabled('pricing');
    for (const target of targets.collect()) {
      for (const l of [target, target.children].filter(Boolean))
        if (!IDENT_RE.test(l.table) || !IDENT_RE.test(l.fk) || !IDENT_RE.test(l.settings))
          throw new Error(`Ungültiges priceTarget ${target.type}`);
      const on = () => isEnabled() && modules.isEnabled(target.module);
      const ext = makeExtensions(target, on);
      target.extend(ext.parentExt);
      if (ext.childExt) target.children.extend(ext.childExt);
      extensionsByTarget.set(target.type, ext);
      lists.push(...ext.lists);
      // Orte in Preiszeilen lassen sich nicht löschen
      locations.registerReference(target.table, 'location_id', 'Preiszeile(n)');
      if (target.children) locations.registerReference(target.children.table, 'location_id', 'Preiszeile(n) von Terminen');
    }
    routes.setLists(lists);
    app.locals.formatMoney = service.formatMoney;
    app.use('/admin/price-groups', modules.gate('pricing', routes.admin));
    app.locals.nav.push({ href: '/admin/price-groups', label: 'Preisgruppen', order: 20, group: 'content', module: 'pricing' });
  },
  /** Weitere Tabelle mit Preiszeilen (Spalte price_group_id) */
  usedIn: (table) => lists.push({ table }),
  /** Wirksame Preise für spätere Module (z. B. Buchungen): { type: { childPricing } } */
  extensionsFor: (type) => extensionsByTarget.get(type) || null,
};
