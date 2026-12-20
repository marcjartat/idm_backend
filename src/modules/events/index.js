const path = require('path');
const files = require('../files');
const routes = require('./events.routes');
const extensions = require('./extensions');
const config = require('../../config');
const time = require('../../lib/time');
const locations = require('../locations');
const occurrences = require('./occurrences.service');
const occRepo = require('./occurrences.repository');
const occRoutes = require('./occurrences.routes');

module.exports = {
  name: 'events',
  label: 'Veranstaltungen',
  description: 'Veranstaltungen mit Bildern, öffentlicher Ansicht und API.',
  viewsDir: path.join(__dirname, 'views'),
  /** Für optionale Module, die Veranstaltungen erweitern (siehe extensions.js). */
  extend: extensions.extend,
  /** Für optionale Module, die Termine erweitern (z. B. Referent:innen). Neuer Termin: entity { id: null, event_id }. */
  extendOccurrence: occurrences.extensions.extend,
  /** Ziel für Inhaltsfelder (Modul custom-fields). Termine erben die Werte. */
  fieldTarget: {
    type: 'event',
    label: 'Veranstaltungen',
    singular: 'Veranstaltung',
    table: 'event_field_values',
    fk: 'event_id',
    // Termine: eigene Werte nur für Felder mit „Termine können abweichen“
    children: {
      label: 'Termine',
      singular: 'Termin',
      table: 'event_occurrence_field_values',
      fk: 'occurrence_id',
      extend: (ext) => occurrences.extensions.extend(ext),
      parentKey: 'event_id', // Eintrag → übergeordnete Veranstaltung (neuer Termin: entity.event_id)
      parentIds: occRepo.eventIdsFor, // { occurrenceId: eventId }
    },
  },
  /** Ziel für Kategorien (Modul categories). Termine übernehmen die Kategorien. */
  categoryTarget: {
    type: 'event',
    label: 'Veranstaltungen',
    singular: 'Veranstaltung',
    table: 'event_categories',
    fk: 'event_id',
    children: { label: 'Termine' },
  },
  /** Ziel für Preise (Modul pricing). Termine erben die Preisliste oder haben eine eigene. */
  priceTarget: {
    type: 'event',
    label: 'Veranstaltungen',
    singular: 'Veranstaltung',
    table: 'event_prices',
    fk: 'event_id',
    settings: 'event_pricing',
    unitLabels: { piece: 'pro Person', hour: 'pro Person und Stunde', day: 'pro Person und Tag', flat: 'pauschal je Buchung' },
    children: {
      label: 'Termine',
      singular: 'Termin',
      table: 'event_occurrence_prices',
      fk: 'occurrence_id',
      settings: 'event_occurrence_pricing',
      extend: (ext) => occurrences.extensions.extend(ext),
      parentKey: 'event_id',
      contexts: async (ids) => Object.fromEntries(
        (await occurrences.hydrate(await occRepo.list({ ids }))).map((o) => [o.id, occurrences.priceContext(o)])),
      upcoming: async (eventIds) => (await occRepo.list({ eventIds, when: 'upcoming', publicOnly: true }))
        .filter((o) => o.status !== 'cancelled').map((o) => ({ id: o.id, parentId: o.event_id })),
    },
  },
  register(app) {
    // Verwaltungsseiten als Bereich für die Rechte (lib/access.js)
    require('../../lib/access').registerArea({ key: 'events', label: 'Veranstaltungen und Termine', prefixes: ['/admin/events', '/admin/occurrences'] });
    // Arbeitsdaten löschen (lib/reset). Orte, Kategorien, Inhaltsfelder, Preisgruppen usw. bleiben.
    const reset = require('../../lib/reset');
    reset.registerPart({
      key: 'events', label: 'Veranstaltungen und Termine samt Bildern', order: 30, count: reset.count('SELECT COUNT(*) AS n FROM events'),
      hint: 'Mit Programm (Tage), Preisen, Voraussetzungen, Buchungseinstellungen und Werten der Inhaltsfelder.',
      async run(conn, ctx) {
        await reset.collectFiles(conn, ctx, 'SELECT DISTINCT file_id AS id FROM event_images');
        await conn.query('DELETE FROM event_occurrences'); // Tage, Orte, Preise, Referent:innen, Einstellungen hängen daran
        for (const t of ['event_images', 'event_requirement_notes', 'event_requirements', 'event_booking']) await conn.query(`DELETE FROM ${t}`);
        await conn.query('DELETE FROM events'); // Übersetzungen, Kategorien, Preise, Feldwerte, Reihen-Zuordnung hängen daran
      },
    });
    // Damit das Dateimodul weiß, dass event_images auf Dateien verweist
    files.registerReference('event_images', 'file_id');
    // Orte in Verwendung lassen sich nicht löschen
    locations.registerReference('event_occurrence_locations', 'location_id', 'Termin(e)');
    locations.registerReference('event_occurrence_session_locations', 'location_id', 'Termin-Tag(e)');
    Object.assign(app.locals, {
      formatDate: time.formatDate,
      formatDateRange: time.formatDateRange,
      formatSessionTime: time.formatSessionTime,
      formatInZone: time.formatInZone,
      isPast: occurrences.isPast,
      registrationOf: occurrences.registration,
      instanceTimezone: config.timezone,
    });
    app.use('/admin/events', routes.admin);
    app.use('/veranstaltungen', routes.pub);
    app.use('/api/events', routes.api);
    app.use('/admin/occurrences', occRoutes.admin);
    app.use('/api/occurrences', occRoutes.api);
    app.locals.nav.push(
      { href: '/admin/events', label: 'Veranstaltungen', order: 10, group: 'content' },
      { href: '/admin/occurrences', label: 'Termine', order: 12, group: 'content' },
      { href: '/veranstaltungen', label: 'Öffentliche Ansicht', order: 80, group: 'views' },
      { href: '/api/events', label: 'API', order: 90, group: 'views' },
    );
  },
};
