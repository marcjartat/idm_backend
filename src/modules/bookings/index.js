const path = require('path');
const modules = require('../../lib/modules');
const routes = require('./bookings.routes');
const service = require('./bookings.service');
const { makeExtensions } = require('./bookings.settings');
const orderSections = require('../orders/sections');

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
    // Verwaltungsseiten als Bereich für die Rechte (lib/access.js)
    require('../../lib/access').registerArea({ key: 'bookings', label: 'Buchungen', prefixes: ['/admin/bookings', '/admin/booking-systems'], module: 'bookings', hint: 'Bearbeiten: bestätigen, ablehnen, stornieren, Zahlung und Notiz, externe Buchungssysteme' });
    require('../../lib/access').registerArea({ key: 'participants', label: 'Teilnehmer', prefixes: ['/admin/participants'], module: 'bookings', hint: 'Ansehen: Teilnehmer je Termin und Listen als Excel; Bearbeiten: Listenvorlagen' });
    // Arbeitsdaten löschen (lib/reset)
    const reset = require('../../lib/reset');
    reset.registerPart({
      key: 'bookings', label: 'Buchungen mit Teilnehmenden, Antworten und Tickets', order: 20, count: reset.count('SELECT COUNT(*) AS n FROM bookings'),
      async run(conn) {
        await conn.query("DELETE FROM access_codes WHERE ref_type = 'booking'"); // Tickets samt Check-ins
        // Aufträge mit Buchungen; Positionen, Buchungen, Teilnehmende, Posten, Antworten, Rückwege aus dem Widget hängen daran
        await conn.query("DELETE FROM orders WHERE id IN (SELECT order_id FROM order_items WHERE kind = 'booking')");
      },
    });
    reset.registerPart({
      key: 'numbers', label: 'Nummernkreise zurücksetzen', order: 90, optional: true, default: true,
      hint: 'Der nächste Auftrag bzw. die nächste Rechnung beginnt wieder bei 1.', count: reset.count('SELECT COUNT(*) AS n FROM number_sequences'),
      async run(conn) { await conn.query('DELETE FROM number_sequences'); },
    });
    const isEnabled = () => modules.isEnabled('bookings');
    const events = modules.all().find((m) => m.name === 'events');
    const ext = makeExtensions(isEnabled);
    events.extend(ext.eventExt);
    events.extendOccurrence(ext.occurrenceExt);
    Object.assign(app.locals, { bookingStatuses: service.STATUSES, formatMoneyBooking: service.money, countryName: require('../../lib/countries').nameOf });
    // Buchungen sind Positionen eines Auftrags: Rechnung, Zahlung, Gutscheine und Nachrichten fragen dort nach
    require('../orders/orders.service').registerKind(require('./order-kind')(routes));
    require('../../lib/outbox').registerRef('booking', { label: 'zur Buchung', module: 'bookings', url: (id) => `/admin/bookings/${id}` });
    app.use(modules.gate('bookings', routes.pub));
    app.use('/api/occurrences', modules.gate('bookings', routes.api));
    app.use('/api/bookings', modules.gate('bookings', routes.tokenApi));
    app.use('/api/events', modules.gate('bookings', routes.eventApi)); // Anfragen ohne Termin
    app.use('/admin/bookings', modules.gate('bookings', routes.admin));
    app.use('/admin/booking-systems', modules.gate('bookings', require('./booking-systems.routes').admin));
    // Teilnehmer je Termin mit Listenvorlagen (Excel); andere Module hängen Bereiche an (lib/participants)
    app.use('/admin/participants', modules.gate('bookings', require('./participants.routes').admin));
    app.locals.nav.push({ href: '/admin/bookings', label: 'Buchungen', order: 14.1, group: 'sales', module: 'bookings', replacedBy: '/admin/orders' },
      { href: '/admin/participants', label: 'Teilnehmer', order: 15, group: 'sales', module: 'bookings' },
      { href: '/admin/booking-systems', label: 'Externe Buchungssysteme', order: 18, group: 'sales', module: 'bookings' });
    // Tickets mit Code (lib/codes): abgleichen bei Bestätigung, Änderung, Storno; Anzeige, PDF und API
    const tickets = require('./booking-tickets');
    tickets.register();
    // Berichte (Modul reports): Auslastung, Teilnehmende
    require('./booking-reports').register();
    service.extensions.extend({
      name: 'tickets',
      isEnabled,
      async adminData(booking) {
        const s = await tickets.settingFor(booking);
        const list = await tickets.list(booking, require('../../lib/i18n').MAIN, { revoked: true });
        if (!list.length && !(s && s.ticket_action)) return null;
        const codes = require('../../lib/codes');
        const scans = await codes.scans(list.map((t) => t.id));
        const all = await codes.forRef('booking', booking.id, { revoked: true });
        for (const t of list) {
          t.last = scans.find((x) => x.code_id === t.id && !x.undone_at) || null;
          t.revoked_reason = (all.find((c) => c.id === t.id) || {}).revoked_reason || null;
        }
        const a = s && s.ticket_action ? codes.action(s.ticket_action) : null;
        return { tickets: list, actionLabel: a ? a.label : (s && s.ticket_action) || 'QR-Code', bookingId: booking.id };
      },
      adminView: 'bookings/_tickets_admin',
      async publicData(booking, participants, lang) {
        const list = (await tickets.list(booking, lang)).filter((t) => !t.revoked);
        if (list.length) return { tickets: list, noteHtml: await tickets.noteHtml(lang) };
        if (await tickets.pendingFor(booking)) {
          return { tickets: [], pendingHtml: await require('./bookings.service').hintHtml('booking_tickets_pending', lang, 'ticket.pending') };
        }
        return null;
      },
      publicView: 'bookings/_tickets_public',
      async apiData(booking, participants, lang) {
        const list = (await tickets.list(booking, lang)).filter((t) => !t.revoked);
        // Noch nicht bestätigt: Tickets folgen (Hinweis booking_tickets_pending aus /api/config)
        if (!list.length) return (await tickets.pendingFor(booking)) ? { pending: true, items: [], pdf_url: null } : null;
        const base = require('../../config').publicUrl;
        return {
          items: list.map((t) => ({ id: t.id, participant_id: t.participant_id, seq: t.seq, label: t.label, action: t.action,
            url: t.url, qr_svg_url: base + t.qr_svg, qr_png_url: base + t.qr_png })),
          pending: false,
          pdf_url: `${base}/buchung/${booking.access_token}/tickets.pdf`,
        };
      },
    });
    // Rechnungen und Zahlungen gehören zum Auftrag; die Buchung reicht ihn mit seinen Spalten weiter
    const orderOf = (booking) => orderSections.forItem({ ...booking, id: booking.order_id }, booking.id);
    orderSections.onRegister((s) => {
      const section = { name: s.name, isEnabled: s.isEnabled, adminView: s.adminView, publicView: s.publicView, cancelView: s.cancelView };
      for (const f of ['adminData', 'publicData', 'cancelData']) if (s[f]) section[f] = (booking) => (orderSections.fits(s, orderOf(booking)) ? s[f](orderOf(booking)) : null);
      if (s.apiData) section.apiData = (booking, participants, lang) => (orderSections.fits(s, orderOf(booking)) ? s.apiData(orderOf(booking), lang) : null);
      for (const f of ['onCancel', 'onReduce']) if (s[f]) section[f] = (conn, booking, ...rest) => s[f](conn, orderOf(booking), ...rest);
      service.extensions.extend(section);
    });
    // Gehaltene Plätze (Online-Zahlung) nach Ablauf freigeben
    require('../../lib/jobs').register('booking-holds', 60 * 1000, service.expireHolds);
  },
  /** Für Module, die das Buchungsformular und die Buchungsseiten erweitern */
  extendBooking: service.extensions.extend,
  /** Buchung über den geheimen Link (für Seiten anderer Module unter /buchung/:token/…) */
  bookingByToken: routes.byToken,
  parseBookingForm: routes.parseForm,
  /** API: JSON oder multipart lesen (für /api/bookings/:token/… anderer Module) */
  jsonOrMultipart: routes.jsonOrMultipart,
  renderBookingPage: routes.renderBookingPage,
  renderAdminBooking: routes.renderAdminBooking,
};
