const path = require('path');
const modules = require('../../lib/modules');
const routes = require('./bookings.routes');
const service = require('./bookings.service');
const { makeExtensions } = require('./bookings.settings');

// Optionales Modul: Buchungen. Die Buchungsart steht an der Veranstaltung, Termine erben sie oder
// haben eine eigene: direkt buchen, nur anfragen, externes System (Link) oder keine Buchung.
// Direkte Buchungen und Anfragen liegen in derselben Tabelle und unterscheiden sich im Status.
// Preise werden bei der Buchung eingefroren (Modul pricing, falls aktiv). Bezahlt wird vorerst
// auf Rechnung; Zahlungsanbieter und Weiterverarbeitung kommen als eigene Module.
//
// Andere Module erweitern das Buchungsformular und die Detailseiten über extendBooking()
// (siehe booking-extensions.js), z. B. Voraussetzungen und Nachweise je teilnehmender Person.
module.exports = {
  name: 'bookings',
  label: 'Buchungen',
  description: 'Buchen und Anfragen je Termin, Links zu externen Buchungssystemen, Plätze, eingefrorene Preise, Zahlung auf Rechnung.',
  optional: true,
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    const isEnabled = () => modules.isEnabled('bookings');
    const events = modules.all().find((m) => m.name === 'events');
    const ext = makeExtensions(isEnabled);
    events.extend(ext.eventExt);
    events.extendOccurrence(ext.occurrenceExt);
    Object.assign(app.locals, { bookingStatuses: service.STATUSES, formatMoneyBooking: service.money, countryName: require('../../lib/countries').nameOf });
    app.use(modules.gate('bookings', routes.pub));
    app.use('/api/occurrences', modules.gate('bookings', routes.api));
    app.use('/admin/bookings', modules.gate('bookings', routes.admin));
    app.locals.nav.push({ href: '/admin/bookings', label: 'Buchungen', order: 14, module: 'bookings' });
  },
  /** Für Module, die das Buchungsformular und die Buchungsseiten erweitern */
  extendBooking: service.extensions.extend,
  /** Buchung über den geheimen Link (für Seiten anderer Module unter /buchung/:token/…) */
  bookingByToken: routes.byToken,
  parseBookingForm: routes.parseForm,
  renderBookingPage: routes.renderBookingPage,
  renderAdminBooking: routes.renderAdminBooking,
};
