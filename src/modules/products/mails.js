// Mail „Zusätze geändert“: geht hinaus, wenn das Team Zusätze zusagt, ablehnt oder ändert und „Mail an die Person“ anhakt
const config = require('../../config');
const i18n = require('../../lib/i18n');
const orders = require('../orders/orders.service');
const addons = require('../orders/addons');

const PLACEHOLDERS = [
  { key: 'vorname', label: 'Vorname der Person' }, { key: 'nachname', label: 'Nachname der Person' },
  { key: 'auftragsnummer', label: 'Nummer des Auftrags' }, { key: 'titel', label: 'Veranstaltung bzw. Raum' },
  { key: 'zusaetze', label: 'Zusätze mit Stand und Preis', block: true }, { key: 'summe', label: 'Neue Gesamtsumme bzw. „auf Anfrage“' },
  { key: 'link', label: 'Link zur Buchung bzw. Anfrage', block: true }, { key: 'absender', label: 'Name des Absenders (Einstellungen)' },
];
const body = (hello, text, total, link, bye) => `<p>${hello}</p>\n<p>${text}</p>\n<p>{{zusaetze}}</p>\n<p>${total}: {{summe}}</p>\n<p>${link}: {{link}}</p>\n<p>${bye}<br>{{absender}}</p>`;
const TEMPLATES = [{
  key: 'order_addons', label: 'Zusätze geändert', recipient: 'booker', who: 'buchende bzw. anfragende Person', when: 'Das Team ändert Zusätze oder entscheidet über offene und hakt „Mail an die Person“ an.',
  subject: 'Ihre Zusätze zu {{auftragsnummer}}: {{titel}}', body: body('Guten Tag {{vorname}} {{nachname}},', 'zu <b>{{titel}}</b> gilt jetzt:', 'Gesamtsumme', 'Alle Angaben finden Sie hier', 'Freundliche Grüße'),
}];
const SHIPPED = {
  en: { order_addons: { subject: 'Your extras for {{auftragsnummer}}: {{titel}}', body: body('Dear {{vorname}} {{nachname}},', 'The current status of your extras for <b>{{titel}}</b>:', 'Total', 'You can find all details here', 'Kind regards') } },
  it: { order_addons: { subject: 'I suoi extra per {{auftragsnummer}}: {{titel}}', body: body('Gentile {{vorname}} {{nachname}},', 'lo stato attuale degli extra per <b>{{titel}}</b>:', 'Totale', 'Trova tutti i dettagli qui', 'Cordiali saluti') } },
  es: { order_addons: { subject: 'Sus extras para {{auftragsnummer}}: {{titel}}', body: body('Estimado/a {{vorname}} {{nachname}}:', 'el estado actual de sus extras para <b>{{titel}}</b>:', 'Total', 'Encontrará todos los datos aquí', 'Un cordial saludo') } },
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const values = (o, rows, lang, url) => ({
  text: { vorname: o.first_name, nachname: o.last_name, auftragsnummer: o.number, titel: o.title, summe: o.total_cents == null ? i18n.t(lang, 'room.on_request') : addons.money(o.total_cents, lang) },
  html: { zusaetze: rows.length ? addons.html(rows, lang) : `<p>${esc(i18n.t(lang, 'addons.none'))}</p>`, link: `<a href="${esc(url)}">${esc(url)}</a>` },
});

const SET = {
  module: 'products', refType: 'order', placeholders: PLACEHOLDERS, templates: TEMPLATES, shipped: SHIPPED,
  async load(id) {
    const row = await orders.load(id);
    if (!row || !row.email) return null;
    const lang = i18n.pick(row.lang);
    const o = await orders.load(id, { lang });
    const rows = (await addons.list(o.items.map((i) => i.id))).filter((r) => r.status !== 'cancelled');
    return { to: o.email, lang, values: values(o, rows, lang, orders.pageUrl(o)) };
  },
  sample: (lang) => values({ first_name: 'Maria', last_name: 'Muster', number: 'B-2026-00042', title: 'Seminar', total_cents: 31400 }, [{ label: 'Mittagessen', quantity: 2, status: 'active', total_cents: 2400 }], lang, `${config.publicUrl}/buchung/beispiel`),
};

module.exports = {
  register() {
    const messages = require('../messages/messages.service');
    messages.registerTemplates(SET);
    require('../../lib/events').on('order.addons', async ({ id, notify, userId }) => { if (notify) await messages.queueTemplate('order_addons', id, { userId }); });
  },
};
