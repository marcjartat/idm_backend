// Mails zu Raumanfragen und Raumbuchungen: Vorlagen und Platzhalter für das Modul „Nachrichten“ (dort änderbar). Ist es aus, geht nichts hinaus.
const config = require('../../config');
const i18n = require('../../lib/i18n');
const service = require('./requests.service');
const addons = require('../orders/addons');
const { paymentProviders, overLimit } = require('../orders/amounts');

const WITH_ADDONS = ['room_request_received', 'room_request_confirmed', 'room_booking_confirmed', 'staff_room_request', 'staff_room_booking'];
const PLACEHOLDERS = [
  { key: 'vorname', label: 'Vorname der anfragenden Person' },
  { key: 'nachname', label: 'Nachname der anfragenden Person' },
  { key: 'firma', label: 'Firma bzw. Organisation' },
  { key: 'email', label: 'E-Mail der anfragenden Person' },
  { key: 'telefon', label: 'Telefon der anfragenden Person' },
  { key: 'anfragenummer', label: 'Nummer des Auftrags, z. B. A-2026-00012' },
  { key: 'raum', label: 'Name des Raums bzw. der Kombination' },
  { key: 'zeitraum', label: 'Tag(e) und Uhrzeit' },
  { key: 'anzahl', label: 'Anzahl Personen (leer ohne Angabe)' },
  { key: 'preis', label: 'Richtpreis bzw. nach der Zusage der vereinbarte Preis, sonst „auf Anfrage“' },
  { key: 'zusaetze', label: 'Gewählte Zusätze mit Preisen und die Summe (leer ohne Zusätze)', block: true, only: WITH_ADDONS },
  { key: 'nachricht', label: 'Nachricht der anfragenden Person', block: true },
  { key: 'antwort', label: 'Ihre Nachricht bei Zusage, Absage oder Storno (leer ohne Nachricht)', block: true },
  { key: 'zahlung', label: 'Bitte um Online-Zahlung mit Link, solange sie offen ist (sonst leer)', block: true, only: ['room_request_confirmed', 'room_booking_confirmed'] },
  { key: 'link', label: 'Link zur Seite der Anfrage bzw. Buchung', block: true },
  { key: 'link_verwaltung', label: 'Link in die Verwaltung', block: true, only: ['staff_room_request', 'staff_room_booking', 'staff_room_cancelled'] },
  { key: 'absender', label: 'Name des Absenders (Einstellungen)' },
];
const who = 'anfragende bzw. buchende Person';
const TEMPLATES = [
  {
    key: 'room_request_received', label: 'Raumanfrage eingegangen', recipient: 'booker', who,
    when: 'Jemand fragt öffentlich oder über die API einen Raum an.',
    subject: 'Ihre Raumanfrage {{anfragenummer}}: {{raum}}',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>vielen Dank für Ihre Anfrage:</p>
<p><b>{{raum}}</b><br>{{zeitraum}}<br>Preis (unverbindlich): {{preis}}</p>
<p>Wir prüfen sie und melden uns so bald wie möglich. Erst mit unserer Zusage ist der Raum für Sie reserviert.</p>
<p>Den Stand Ihrer Anfrage sehen Sie hier: {{link}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'room_request_confirmed', label: 'Raumanfrage zugesagt', recipient: 'booker', who,
    when: 'Eine Raumanfrage wird in der Verwaltung zugesagt.',
    subject: 'Zusage: {{raum}}, {{zeitraum}}',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>wir sagen Ihnen den Raum gerne zu:</p>
<p><b>{{raum}}</b><br>{{zeitraum}}<br>Preis: {{preis}}</p>
<p>{{antwort}}</p>
<p>{{zahlung}}</p>
<p>Alle Angaben finden Sie hier: {{link}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'room_booking_confirmed', label: 'Raum direkt gebucht', recipient: 'booker', who,
    when: 'Jemand bucht einen Raum direkt; bei Online-Zahlung, sobald bezahlt ist.',
    subject: 'Gebucht: {{raum}}, {{zeitraum}}',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>vielen Dank für Ihre Buchung {{anfragenummer}}. Der Raum ist für Sie reserviert:</p>
<p><b>{{raum}}</b><br>{{zeitraum}}<br>Preis: {{preis}}</p>
<p>{{zahlung}}</p>
<p>Alle Angaben finden Sie hier: {{link}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'room_request_declined', label: 'Raumanfrage abgesagt', recipient: 'booker', who,
    when: 'Eine Raumanfrage wird in der Verwaltung abgesagt.',
    subject: 'Ihre Raumanfrage {{anfragenummer}}: {{raum}}',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>leider können wir Ihnen <b>{{raum}}</b> für diesen Zeitraum nicht anbieten: {{zeitraum}}.</p>
<p>{{antwort}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'room_request_cancelled', label: 'Raum storniert', recipient: 'booker', who,
    when: 'Ein zugesagter oder gebuchter Raum wird storniert, in der Verwaltung oder von der Person selbst; auch, wenn sie ihre Anfrage zurückzieht.',
    subject: 'Storniert: {{raum}}, {{zeitraum}}',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>Ihre Reservierung {{anfragenummer}} ist storniert:</p>
<p><b>{{raum}}</b><br>{{zeitraum}}</p>
<p>{{antwort}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'staff_room_request', label: 'Ans Team: neue Raumanfrage', recipient: 'staff',
    when: 'Jemand fragt öffentlich oder über die API einen Raum an.',
    subject: 'Neue Raumanfrage {{anfragenummer}}: {{raum}}',
    body: `<p><b>{{raum}}</b><br>{{zeitraum}}<br>Personen: {{anzahl}}<br>Richtpreis: {{preis}}</p>
<p>{{vorname}} {{nachname}} {{firma}}<br>{{email}} {{telefon}}</p>
<p>{{nachricht}}</p>
<p>Prüfen und antworten: {{link_verwaltung}}</p>`,
  },
  {
    key: 'staff_room_booking', label: 'Ans Team: Raum direkt gebucht', recipient: 'staff',
    when: 'Jemand bucht einen Raum direkt; bei Online-Zahlung, sobald bezahlt ist.',
    subject: 'Raum gebucht {{anfragenummer}}: {{raum}}, {{zeitraum}}',
    body: `<p><b>{{raum}}</b><br>{{zeitraum}}<br>Personen: {{anzahl}}<br>Preis: {{preis}}</p>
<p>{{vorname}} {{nachname}} {{firma}}<br>{{email}} {{telefon}}</p>
<p>{{nachricht}}</p>
<p>Ansehen: {{link_verwaltung}}</p>`,
  },
  {
    key: 'staff_room_cancelled', label: 'Ans Team: Raum selbst storniert', recipient: 'staff',
    when: 'Eine Person storniert ihre Raumbuchung selbst oder zieht ihre Anfrage zurück.',
    subject: 'Selbst storniert {{anfragenummer}}: {{raum}}, {{zeitraum}}',
    body: `<p>{{vorname}} {{nachname}} {{firma}} hat storniert:</p>
<p><b>{{raum}}</b><br>{{zeitraum}}</p>
<p>Ansehen: {{link_verwaltung}}</p>`,
  },
];

for (const t of TEMPLATES) t.autoBlocks = [...(WITH_ADDONS.includes(t.key) ? ['zusaetze'] : []), ...(['room_request_confirmed', 'room_booking_confirmed'].includes(t.key) ? ['zahlung'] : [])];

const SHIPPED = {
  en: {
    room_request_received: {
      subject: 'Your room request {{anfragenummer}}: {{raum}}',
      body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>thank you for your request:</p>
<p><b>{{raum}}</b><br>{{zeitraum}}<br>Price (not binding): {{preis}}</p>
<p>We will check it and get back to you as soon as possible. The room is only reserved for you once we have confirmed it.</p>
<p>You can follow your request here: {{link}}</p>
<p>Kind regards<br>{{absender}}</p>`,
    },
    room_request_confirmed: {
      subject: 'Confirmed: {{raum}}, {{zeitraum}}',
      body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>we are pleased to confirm your room:</p>
<p><b>{{raum}}</b><br>{{zeitraum}}<br>Price: {{preis}}</p>
<p>{{antwort}}</p>
<p>{{zahlung}}</p>
<p>You can find all the details here: {{link}}</p>
<p>Kind regards<br>{{absender}}</p>`,
    },
    room_booking_confirmed: {
      subject: 'Booked: {{raum}}, {{zeitraum}}',
      body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>thank you for your booking {{anfragenummer}}. The room is reserved for you:</p>
<p><b>{{raum}}</b><br>{{zeitraum}}<br>Price: {{preis}}</p>
<p>{{zahlung}}</p>
<p>You can find all the details here: {{link}}</p>
<p>Kind regards<br>{{absender}}</p>`,
    },
    room_request_declined: {
      subject: 'Your room request {{anfragenummer}}: {{raum}}',
      body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>unfortunately we cannot offer you <b>{{raum}}</b> for this period: {{zeitraum}}.</p>
<p>{{antwort}}</p>
<p>Kind regards<br>{{absender}}</p>`,
    },
    room_request_cancelled: {
      subject: 'Cancelled: {{raum}}, {{zeitraum}}',
      body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>your reservation {{anfragenummer}} has been cancelled:</p>
<p><b>{{raum}}</b><br>{{zeitraum}}</p>
<p>{{antwort}}</p>
<p>Kind regards<br>{{absender}}</p>`,
    },
  },
  it: {
    room_request_received: {
      subject: 'La Sua richiesta di sala {{anfragenummer}}: {{raum}}',
      body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>grazie per la Sua richiesta:</p>
<p><b>{{raum}}</b><br>{{zeitraum}}<br>Prezzo (non vincolante): {{preis}}</p>
<p>La verificheremo e Le risponderemo al più presto. La sala è riservata per Lei solo dopo la nostra conferma.</p>
<p>Può seguire la richiesta qui: {{link}}</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
    },
    room_request_confirmed: {
      subject: 'Conferma: {{raum}}, {{zeitraum}}',
      body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>siamo lieti di confermarLe la sala:</p>
<p><b>{{raum}}</b><br>{{zeitraum}}<br>Prezzo: {{preis}}</p>
<p>{{antwort}}</p>
<p>{{zahlung}}</p>
<p>Tutti i dettagli sono disponibili qui: {{link}}</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
    },
    room_booking_confirmed: {
      subject: 'Prenotata: {{raum}}, {{zeitraum}}',
      body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>grazie per la Sua prenotazione {{anfragenummer}}. La sala è riservata per Lei:</p>
<p><b>{{raum}}</b><br>{{zeitraum}}<br>Prezzo: {{preis}}</p>
<p>{{zahlung}}</p>
<p>Tutti i dettagli sono disponibili qui: {{link}}</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
    },
    room_request_declined: {
      subject: 'La Sua richiesta di sala {{anfragenummer}}: {{raum}}',
      body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>purtroppo non possiamo offrirLe <b>{{raum}}</b> per questo periodo: {{zeitraum}}.</p>
<p>{{antwort}}</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
    },
    room_request_cancelled: {
      subject: 'Annullata: {{raum}}, {{zeitraum}}',
      body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>la Sua prenotazione {{anfragenummer}} è stata annullata:</p>
<p><b>{{raum}}</b><br>{{zeitraum}}</p>
<p>{{antwort}}</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
    },
  },
  es: {
    room_request_received: {
      subject: 'Su solicitud de sala {{anfragenummer}}: {{raum}}',
      body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>gracias por su solicitud:</p>
<p><b>{{raum}}</b><br>{{zeitraum}}<br>Precio (no vinculante): {{preis}}</p>
<p>La revisaremos y le responderemos lo antes posible. La sala solo queda reservada para usted con nuestra confirmación.</p>
<p>Puede consultar el estado de su solicitud aquí: {{link}}</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
    },
    room_request_confirmed: {
      subject: 'Confirmada: {{raum}}, {{zeitraum}}',
      body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>nos complace confirmarle la sala:</p>
<p><b>{{raum}}</b><br>{{zeitraum}}<br>Precio: {{preis}}</p>
<p>{{antwort}}</p>
<p>{{zahlung}}</p>
<p>Encontrará todos los datos aquí: {{link}}</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
    },
    room_booking_confirmed: {
      subject: 'Reservada: {{raum}}, {{zeitraum}}',
      body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>gracias por su reserva {{anfragenummer}}. La sala está reservada para usted:</p>
<p><b>{{raum}}</b><br>{{zeitraum}}<br>Precio: {{preis}}</p>
<p>{{zahlung}}</p>
<p>Encontrará todos los datos aquí: {{link}}</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
    },
    room_request_declined: {
      subject: 'Su solicitud de sala {{anfragenummer}}: {{raum}}',
      body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>lamentablemente no podemos ofrecerle <b>{{raum}}</b> para este período: {{zeitraum}}.</p>
<p>{{antwort}}</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
    },
    room_request_cancelled: {
      subject: 'Cancelada: {{raum}}, {{zeitraum}}',
      body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>su reserva {{anfragenummer}} ha sido cancelada:</p>
<p><b>{{raum}}</b><br>{{zeitraum}}</p>
<p>{{antwort}}</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
    },
  },
};

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);
const pre = (s) => (s ? `<p>${esc(s).replace(/\n/g, '<br>')}</p>` : '');
const link = (url) => `<a href="${esc(url)}">${esc(url)}</a>`;

/** Zugesagt, online bezahlbar und noch offen: Bitte mit Link zur Bezahlung */
const payLine = (r, lang) => (r.status === 'confirmed' && ['online', 'both'].includes(r.payment_options) && r.payment_status === 'open' && r.total_cents > 0 && paymentProviders().length
  && (r.payment_method === 'online' || !overLimit(r.total_cents))
  ? `<p>${esc(i18n.t(lang, 'msg.pay_online', { amount: service.money(r.total_cents, lang) }))} ${link(`${service.pageUrl(r.access_token)}#bezahlen`)}</p>` : '');

/** Werte der Platzhalter → { text, html } */
const values = (r, lang, extra = []) => ({
  text: {
    vorname: r.first_name, nachname: r.last_name, firma: r.company || '', email: r.email || '', telefon: r.phone || '',
    anfragenummer: r.number, raum: r.target.name, zeitraum: r.when, anzahl: r.persons == null ? '' : String(r.persons), preis: service.priceLine(r, lang),
  },
  html: { zusaetze: extra.length ? `${addons.html(extra, lang)}<p><b>${esc(i18n.t(lang, 'addons.total'))}: ${esc(service.totalLine(r, lang))}</b></p>` : '', nachricht: pre(r.message), antwort: pre(r.reply), zahlung: payLine(r, lang), link: link(service.pageUrl(r.access_token)), link_verwaltung: link(`${config.publicUrl}/admin/rooms/requests/${r.id}`) },
});

const SAMPLE = {
  id: 'beispiel', access_token: 'beispiel', number: 'A-2026-00042', status: 'confirmed', payment_options: 'both', payment_status: 'open', first_name: 'Maria', last_name: 'Muster', company: 'Muster GmbH', email: 'maria@example.com', phone: '+43 1 234567',
  target: { name: 'Großer Saal' }, first_date: '2027-03-09', last_date: '2027-03-09', start_time: '09:00', end_time: '17:00', persons: 40, price_cents: 48000, total_cents: 54000,
  message: 'Wir planen eine Tagung mit Mittagessen.', reply: 'Der Raum ist ab 8 Uhr für Sie offen.',
};

const SET = {
  module: 'room-booking', refType: 'room_request', placeholders: PLACEHOLDERS, templates: TEMPLATES, shipped: SHIPPED,
  /** → { to, lang, values } in der Sprache der Anfrage bzw. deutsch fürs Team */
  async load(id, { staff }) {
    const [r0] = await service.find({ id });
    if (!r0) return null;
    const lang = staff ? i18n.MAIN : i18n.pick(r0.lang);
    const r = lang === i18n.MAIN ? r0 : (await service.find({ id, lang }))[0];
    return { to: r.email, lang, values: values(r, lang, (await addons.list(id)).filter((x) => ['active', 'requested'].includes(x.status))) };
  },
  sample: (lang) => values({ ...SAMPLE, when: service.spanText(SAMPLE, lang) }, lang, addons.isOn() ? [{ label: 'Beamer', quantity: 1, status: 'active', total_cents: 6000 }] : []),
};

const DECIDED = { confirmed: 'room_request_confirmed', declined: 'room_request_declined', cancelled: 'room_request_cancelled' };

function register(events) {
  const messages = require('../messages/messages.service');
  messages.registerTemplates(SET);
  events.on('room.requested', async ({ id, source, cart }) => {
    if (source === 'admin') return; // vom Team angelegt, es weiß schon Bescheid
    if (!cart) await messages.queueTemplate('room_request_received', id);
    await messages.queueTemplate('staff_room_request', id);
  });
  events.on('room.booked', async ({ id, cart }) => {
    if (cart) return; // gemeinsame Mail zum Auftrag (orders/mails)
    await messages.queueTemplate('room_booking_confirmed', id);
    await messages.queueTemplate('staff_room_booking', id);
  });
  events.on('room.decided', async ({ id, status, notify, userId, by }) => {
    if (notify) await messages.queueTemplate(DECIDED[status], id, { userId });
    if (by === 'booker') await messages.queueTemplate('staff_room_cancelled', id);
  });
}

module.exports = { register };
