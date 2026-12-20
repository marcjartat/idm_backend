const path = require('path');
const modules = require('../../lib/modules');
const files = require('../files');
const routes = require('./requirements.routes');
const service = require('./requirements.service');
const repo = require('./requirements.repository');

// Optionales Modul: Voraussetzungen (z. B. Kälteschein Kategorie A) und Nachweise.
// Die Liste der Voraussetzungen gilt für die ganze Instanz. Je Eintrag wird festgelegt, was abgefragt
// wird: Bestätigung, eine Angabe (z. B. Nummer) und/oder eine Datei. An der Veranstaltung werden
// Voraussetzungen ausgewählt, je mit Zeitpunkt: beim Buchen verpflichtend oder nachreichen bis n Tage
// vor Beginn. Termine übernehmen sie. Dazu kommt ein freier Text „Weitere Hinweise“.
//
// Mit dem Modul bookings fragt das Buchungsformular die Nachweise je teilnehmender Person ab.
// Nachweise lassen sich über den Link der Buchung nachreichen und in der Verwaltung prüfen.
// Dateien sind privat (nicht über /files/:id abrufbar).
module.exports = {
  name: 'requirements',
  label: 'Voraussetzungen',
  description: 'Voraussetzungen je Veranstaltung (z. B. Scheine, Ausbildungen), Nachweise beim Buchen oder später, Prüfung in der Verwaltung.',
  optional: true,
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    // Verwaltungsseiten als Bereich für die Rechte (lib/access.js)
    require('../../lib/access').registerArea({ key: 'requirements', label: 'Voraussetzungen und Nachweise', prefixes: ['/admin/requirements'], module: 'requirements', hint: 'Bearbeiten: Nachweise prüfen' });
    // Arbeitsdaten löschen (lib/reset): hochgeladene Nachweise gehen mit den Buchungen
    const reset = require('../../lib/reset');
    reset.registerPart({
      key: 'requirement-files', label: 'Hochgeladene Nachweise', order: 18,
      count: reset.count('SELECT COUNT(*) AS n FROM booking_participant_requirements WHERE file_id IS NOT NULL'),
      async run(conn, ctx) {
        await reset.collectFiles(conn, ctx, 'SELECT file_id AS id FROM booking_participant_requirements WHERE file_id IS NOT NULL');
        await conn.query('DELETE FROM booking_participant_requirements');
      },
    });
    const isEnabled = () => modules.isEnabled('requirements');
    const events = modules.all().find((m) => m.name === 'events');
    events.extend({
      name: 'requirements',
      isEnabled,
      formView: 'requirements/_event_form',
      publicView: 'requirements/_public',
      form: service.eventForm,
      read: service.readEvent,
      async save(conn, id, values) {
        if (!values) return;
        await repo.saveForEvent(conn, id, values.items, values.note);
        // Ohne deutschen Hinweis keine Übersetzungen
        if (!values.note) await conn.query('DELETE FROM event_requirement_note_translations WHERE event_id = ?', [id]);
        else await service.trNote.save(conn, id, values.noteTr);
      },
      async copy(conn, fromId, toId) {
        await repo.copyForEvent(conn, fromId, toId);
        await service.trNote.copy(conn, fromId, toId);
      },
      output: service.eventOutput,
    });
    files.registerReference('booking_participant_requirements', 'file_id');

    const bookings = modules.all().find((m) => m.name === 'bookings');
    if (bookings) {
      const both = () => isEnabled() && modules.isEnabled('bookings');
      bookings.extendBooking({
        name: 'requirements',
        isEnabled: both,
        formData: service.bookingFormData,
        participantView: 'requirements/_participant',
        read: service.bookingRead,
        save: service.bookingSave,
        adminData: service.byParticipant,
        adminView: 'requirements/_booking_admin',
        publicData: service.byParticipant,
        publicView: 'requirements/_booking_public',
        apiOptions: service.apiOptions,
        fromJson: service.fromJson,
        apiData: service.apiData,
        // Andere Person (Name geändert): bisherige Nachweise gelten nicht mehr
        onParticipantChange: async (conn, booking, before, after) => { if (after.nameChanged) await repo.resetProofs(conn, after.id); },
      });
      app.use(modules.gate('requirements', modules.gate('bookings', routes.makePublic(bookings))));
      app.use('/api/bookings', modules.gate('requirements', modules.gate('bookings', routes.makeApi(bookings))));
    }
    app.locals.proofStatuses = service.PROOF_STATUSES;
    app.use('/admin/requirements', modules.gate('requirements', routes.admin));
    // Nachweise als Spalten in Berichten, auf der Teilnehmerseite und in Listenvorlagen (lib/reports)
    require('./requirements.reports').register();
    app.locals.nav.push({ href: '/admin/requirements', label: 'Voraussetzungen', order: 21, group: 'content', module: 'requirements' });
  },
};
