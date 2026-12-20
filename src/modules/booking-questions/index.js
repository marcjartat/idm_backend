const path = require('path');
const modules = require('../../lib/modules');
const routes = require('./questions.routes');
const service = require('./questions.service');

// Optionales Modul: Buchungsfragen, z. B. Partnernummer (je Buchung) oder Essenswünsche (je Person).
// Katalog für die ganze Instanz; an der Veranstaltung ausgewählt, je mit Pflicht. Termine übernehmen die Auswahl.
// Das Buchungsformular fragt sie ab (bei „nur Anzahl“ nur die Fragen je Buchung); Anfragen ohne Termin nicht.
module.exports = {
  name: 'booking-questions',
  label: 'Buchungsfragen',
  description: 'Zusätzliche Fragen beim Buchen, je Buchung oder je Person (Text, Zahl, Ja/Nein, Auswahl), je Veranstaltung wählbar.',
  optional: true,
  requires: ['bookings'],
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    require('../../lib/access').registerArea({ key: 'booking-questions', label: 'Buchungsfragen', prefixes: ['/admin/booking-questions'], module: 'booking-questions' });
    const isEnabled = () => modules.isEnabled('booking-questions') && modules.isEnabled('bookings');
    modules.all().find((m) => m.name === 'events').extend({
      name: 'booking-questions',
      isEnabled,
      formView: 'booking-questions/_event_form',
      form: service.eventForm,
      read: service.readEvent,
      save: service.saveEvent,
      copy: service.copyEvent,
    });
    modules.all().find((m) => m.name === 'bookings').extendBooking({
      name: 'fields',
      isEnabled,
      formData: service.bookingFormData,
      bookingView: 'booking-questions/_booking',
      participantView: 'booking-questions/_participant',
      read: service.bookingRead,
      save: service.bookingSave,
      adminData: service.adminData,
      adminView: 'booking-questions/_answers',
      publicData: (b, participants, lang) => service.grouped(b, participants, lang),
      publicView: 'booking-questions/_answers',
      apiOptions: service.apiOptions,
      fromJson: service.fromJson,
      apiData: service.apiData,
      editForm: service.editForm,
      editRead: service.editRead,
      editSave: service.editSave,
      editJson: service.editJson,
    });
    // Berichte (Modul reports): Tagesliste, Antworten, Spalten im Bericht Teilnehmende
    require('./questions.reports').register();
    app.use('/admin/booking-questions', modules.gate('booking-questions', routes.admin));
    // Angaben zur Buchung ändern (Pfad und Recht der Buchungen)
    app.use('/admin/bookings', modules.gate('booking-questions', routes.bookingAnswers));
    app.locals.nav.push({ href: '/admin/booking-questions', label: 'Buchungsfragen', order: 18, group: 'sales', module: 'booking-questions' });
  },
};
