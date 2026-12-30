// Mails zu Aufträgen aus dem Warenkorb und zu einzeln verkauften Produkten: eine gemeinsame statt einer je Position.
// Vorlagen und Platzhalter für das Modul „Nachrichten“ (dort änderbar). Ist es aus, geht nichts hinaus.
const config = require('../../config');
const events = require('../../lib/events');
const i18n = require('../../lib/i18n');
const orders = require('./orders.service');
const pages = require('./order.pages');

const PLACEHOLDERS = [
  { key: 'vorname', label: 'Vorname der bestellenden Person' }, { key: 'nachname', label: 'Nachname der bestellenden Person' }, { key: 'firma', label: 'Firma bzw. Organisation' },
  { key: 'email', label: 'E-Mail der bestellenden Person' }, { key: 'telefon', label: 'Telefon der bestellenden Person' },
  { key: 'auftragsnummer', label: 'Nummer des Auftrags, bei mehreren die des fest gebuchten' }, { key: 'titel', label: 'Alles im Auftrag, durch Komma getrennt' }, { key: 'summe', label: 'Summe des Auftrags' },
  { key: 'positionen', label: 'Alle Positionen mit Stand, Preis und Link, auch die der gemeinsam bestellten Aufträge', block: true, only: ['order_placed', 'order_expired', 'order_confirmed', 'staff_order'] },
  { key: 'storniert', label: 'Was storniert ist', block: true, only: ['order_cancelled'] }, { key: 'erstattung', label: 'Hinweis zur Erstattung (leer ohne)', block: true, only: ['order_cancelled'] },
  { key: 'zahlung', label: 'Bitte um Online-Zahlung mit Link, solange sie offen ist (sonst leer)', block: true, only: ['order_placed', 'order_confirmed'] },
  { key: 'uebergabe', label: 'Hinweis zur Übergabe von Produkten aus „Texte und Links“ (leer ohne Produkte)', block: true, only: ['order_placed', 'order_confirmed'] },
  { key: 'antwort', label: 'Ihre Nachricht bei Zusage oder Absage (leer ohne Nachricht)', block: true, only: ['order_confirmed', 'order_declined'] },
  { key: 'nachricht', label: 'Nachricht der bestellenden Person', block: true, only: ['staff_order'] },
  { key: 'rechnungsnummer', label: 'Rechnungsnummer', only: ['order_invoice', 'order_invoice_cancellation'] }, { key: 'rechnungsbetrag', label: 'Rechnungsbetrag', only: ['order_invoice', 'order_invoice_cancellation'] }, { key: 'faellig_am', label: 'Fällig am', only: ['order_invoice', 'order_invoice_cancellation'] },
  { key: 'zahlungsinfo', label: 'Wie und bis wann zu zahlen ist', block: true, only: ['order_invoice', 'order_invoice_cancellation'] },
  { key: 'link', label: 'Link zur Seite des Auftrags', block: true }, { key: 'link_verwaltung', label: 'Link in die Verwaltung', block: true, only: ['staff_order'] }, { key: 'absender', label: 'Name des Absenders (Einstellungen)' },
];
const TEMPLATES = [
  { key: 'order_placed', label: 'Bestellung eingegangen (mehreres gemeinsam oder Produkte)', recipient: 'booker', who: 'bestellende Person', when: 'Jemand bestellt mehreres gemeinsam oder ein Produkt; bei Online-Zahlung, sobald bezahlt ist. Eine Mail für alles, auch für Angefragtes.', subject: 'Ihre Bestellung {{auftragsnummer}}', body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>vielen Dank für Ihre Bestellung:</p>
<p>{{positionen}}</p>
<p>{{zahlung}}</p>
<p>{{uebergabe}}</p>
<p>Alle Angaben finden Sie hier: {{link}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`, autoBlocks: ['positionen', 'zahlung', 'uebergabe'] },
  { key: 'order_expired', label: 'Bestellung: Zahlung nicht abgeschlossen', recipient: 'booker', who: 'bestellende Person', when: 'Die Online-Zahlung einer Bestellung aus dem Warenkorb wurde nicht rechtzeitig abgeschlossen.', subject: 'Zahlung nicht abgeschlossen: {{auftragsnummer}}', body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>die Online-Zahlung wurde nicht abgeschlossen. Was wir für Sie reserviert hatten, ist wieder frei. Über den Link können Sie noch bezahlen, solange alles verfügbar ist.</p>
<p>{{positionen}}</p>
<p>Alle Angaben finden Sie hier: {{link}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`, autoBlocks: ['positionen'] },
  { key: 'order_confirmed', label: 'Produktanfrage zugesagt', recipient: 'booker', who: 'bestellende Person', when: 'Das Team sagt ein angefragtes Produkt zu und hakt die Mail an.', subject: 'Zusage zu {{auftragsnummer}}: {{titel}}', body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>wir sagen Ihnen gerne zu:</p>
<p>{{positionen}}</p>
<p>{{antwort}}</p>
<p>{{zahlung}}</p>
<p>{{uebergabe}}</p>
<p>Alle Angaben finden Sie hier: {{link}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`, autoBlocks: ['positionen', 'zahlung', 'uebergabe'] },
  { key: 'order_declined', label: 'Produktanfrage abgesagt', recipient: 'booker', who: 'bestellende Person', when: 'Das Team sagt ein angefragtes Produkt ab und hakt die Mail an.', subject: 'Ihre Anfrage {{auftragsnummer}}: {{titel}}', body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>leider können wir Ihnen <b>{{titel}}</b> nicht anbieten.</p>
<p>{{antwort}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`, autoBlocks: [] },
  { key: 'order_cancelled', label: 'Bestellung storniert', recipient: 'booker', who: 'bestellende Person', when: 'Das Team storniert einen Auftrag aus dem Warenkorb ganz oder ein Produkt daraus. Für einzelne Termine und Räume gelten deren Vorlagen.', subject: 'Storniert: {{auftragsnummer}}', body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>aus Ihrem Auftrag ist storniert:</p>
<p>{{storniert}}</p>
<p>{{erstattung}}</p>
<p>Alle Angaben finden Sie hier: {{link}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`, autoBlocks: ['storniert', 'erstattung'] },
  { key: 'order_invoice', label: 'Rechnung zu einer Bestellung', recipient: 'booker', attachPdf: true, pdf: 'invoice', requires: 'invoices', when: 'Eine Rechnung zu einem Auftrag aus dem Warenkorb oder zu einem Produkt wurde erstellt. PDF anhängen = die Rechnung.', subject: 'Rechnung {{rechnungsnummer}} zu {{auftragsnummer}}', body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>anbei erhalten Sie die Rechnung {{rechnungsnummer}} zu Ihrem Auftrag {{auftragsnummer}}: <b>{{titel}}</b>.</p>
<p>{{zahlungsinfo}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>` },
  { key: 'order_invoice_cancellation', label: 'Storno-Rechnung zu einer Bestellung', recipient: 'booker', attachPdf: true, pdf: 'invoice', requires: 'invoices', when: 'Eine solche Rechnung wurde storniert, z. B. weil eine Position wegfällt. Im Anhang auch die neue Rechnung über den Rest.', subject: 'Storno-Rechnung {{rechnungsnummer}} zu {{auftragsnummer}}', body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>anbei erhalten Sie die Storno-Rechnung {{rechnungsnummer}} zu Ihrem Auftrag {{auftragsnummer}}. Läuft ein Teil davon weiter, liegt die neue Rechnung darüber bei.</p>
<p>{{zahlungsinfo}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>` },
  { key: 'staff_order', label: 'Ans Team: neue Bestellung', recipient: 'staff', when: 'Jemand bestellt mehreres gemeinsam oder ein Produkt; bei Online-Zahlung, sobald bezahlt ist. Anfragen zu Terminen und Räumen meldet deren eigene Vorlage zusätzlich.', subject: 'Neue Bestellung {{auftragsnummer}} von {{vorname}} {{nachname}}', body: `<p>{{vorname}} {{nachname}} {{firma}}<br>{{email}} {{telefon}}</p>
<p>{{positionen}}</p>
<p>{{nachricht}}</p>
<p>Ansehen: {{link_verwaltung}}</p>`, autoBlocks: ['positionen'] },
];
const SHIPPED = {
  en: {
    order_invoice: { subject: 'Invoice {{rechnungsnummer}} for {{auftragsnummer}}', body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>please find attached invoice {{rechnungsnummer}} for your order {{auftragsnummer}}: <b>{{titel}}</b>.</p>
<p>{{zahlungsinfo}}</p>
<p>Kind regards<br>{{absender}}</p>` },
    order_invoice_cancellation: { subject: 'Credit note {{rechnungsnummer}} for {{auftragsnummer}}', body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>please find attached credit note {{rechnungsnummer}} for your order {{auftragsnummer}}. If part of it continues, the new invoice for that part is attached as well.</p>
<p>{{zahlungsinfo}}</p>
<p>Kind regards<br>{{absender}}</p>` },
    order_placed: { subject: 'Your order {{auftragsnummer}}', body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>thank you for your order:</p>
<p>{{positionen}}</p>
<p>{{zahlung}}</p>
<p>{{uebergabe}}</p>
<p>You can find all details here: {{link}}</p>
<p>Kind regards<br>{{absender}}</p>` },
    order_expired: { subject: 'Payment not completed: {{auftragsnummer}}', body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>the online payment was not completed. What we had reserved for you is available again. You can still pay via the link as long as everything is available.</p>
<p>{{positionen}}</p>
<p>You can find all details here: {{link}}</p>
<p>Kind regards<br>{{absender}}</p>` },
    order_confirmed: { subject: 'Confirmed: {{auftragsnummer}}, {{titel}}', body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>we are pleased to confirm:</p>
<p>{{positionen}}</p>
<p>{{antwort}}</p>
<p>{{zahlung}}</p>
<p>{{uebergabe}}</p>
<p>You can find all details here: {{link}}</p>
<p>Kind regards<br>{{absender}}</p>` },
    order_declined: { subject: 'Your request {{auftragsnummer}}: {{titel}}', body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>unfortunately we cannot offer you <b>{{titel}}</b>.</p>
<p>{{antwort}}</p>
<p>Kind regards<br>{{absender}}</p>` },
    order_cancelled: { subject: 'Cancelled: {{auftragsnummer}}', body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>the following part of your order has been cancelled:</p>
<p>{{storniert}}</p>
<p>{{erstattung}}</p>
<p>You can find all details here: {{link}}</p>
<p>Kind regards<br>{{absender}}</p>` },
  },
  it: {
    order_invoice: { subject: 'Fattura {{rechnungsnummer}} per {{auftragsnummer}}', body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>in allegato trova la fattura {{rechnungsnummer}} relativa al Suo ordine {{auftragsnummer}}: <b>{{titel}}</b>.</p>
<p>{{zahlungsinfo}}</p>
<p>Cordiali saluti<br>{{absender}}</p>` },
    order_invoice_cancellation: { subject: 'Nota di credito {{rechnungsnummer}} per {{auftragsnummer}}', body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>in allegato trova la nota di credito {{rechnungsnummer}} relativa al Suo ordine {{auftragsnummer}}. Se una parte resta valida, è allegata anche la nuova fattura.</p>
<p>{{zahlungsinfo}}</p>
<p>Cordiali saluti<br>{{absender}}</p>` },
    order_placed: { subject: 'Il Suo ordine {{auftragsnummer}}', body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>grazie per il Suo ordine:</p>
<p>{{positionen}}</p>
<p>{{zahlung}}</p>
<p>{{uebergabe}}</p>
<p>Trova tutti i dettagli qui: {{link}}</p>
<p>Cordiali saluti<br>{{absender}}</p>` },
    order_expired: { subject: 'Pagamento non completato: {{auftragsnummer}}', body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>il pagamento online non è stato completato. Quanto riservato per Lei è di nuovo disponibile. Può ancora pagare tramite il link finché tutto è disponibile.</p>
<p>{{positionen}}</p>
<p>Trova tutti i dettagli qui: {{link}}</p>
<p>Cordiali saluti<br>{{absender}}</p>` },
    order_confirmed: { subject: 'Conferma {{auftragsnummer}}: {{titel}}', body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>siamo lieti di confermarLe:</p>
<p>{{positionen}}</p>
<p>{{antwort}}</p>
<p>{{zahlung}}</p>
<p>{{uebergabe}}</p>
<p>Trova tutti i dettagli qui: {{link}}</p>
<p>Cordiali saluti<br>{{absender}}</p>` },
    order_declined: { subject: 'La Sua richiesta {{auftragsnummer}}: {{titel}}', body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>purtroppo non possiamo offrirLe <b>{{titel}}</b>.</p>
<p>{{antwort}}</p>
<p>Cordiali saluti<br>{{absender}}</p>` },
    order_cancelled: { subject: 'Annullato: {{auftragsnummer}}', body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>la seguente parte del Suo ordine è stata annullata:</p>
<p>{{storniert}}</p>
<p>{{erstattung}}</p>
<p>Trova tutti i dettagli qui: {{link}}</p>
<p>Cordiali saluti<br>{{absender}}</p>` },
  },
  es: {
    order_invoice: { subject: 'Factura {{rechnungsnummer}} de {{auftragsnummer}}', body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>adjuntamos la factura {{rechnungsnummer}} de su pedido {{auftragsnummer}}: <b>{{titel}}</b>.</p>
<p>{{zahlungsinfo}}</p>
<p>Un cordial saludo<br>{{absender}}</p>` },
    order_invoice_cancellation: { subject: 'Factura rectificativa {{rechnungsnummer}} de {{auftragsnummer}}', body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>adjuntamos la factura rectificativa {{rechnungsnummer}} de su pedido {{auftragsnummer}}. Si una parte sigue vigente, adjuntamos también la nueva factura.</p>
<p>{{zahlungsinfo}}</p>
<p>Un cordial saludo<br>{{absender}}</p>` },
    order_placed: { subject: 'Su pedido {{auftragsnummer}}', body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>gracias por su pedido:</p>
<p>{{positionen}}</p>
<p>{{zahlung}}</p>
<p>{{uebergabe}}</p>
<p>Encontrará todos los datos aquí: {{link}}</p>
<p>Un cordial saludo<br>{{absender}}</p>` },
    order_expired: { subject: 'Pago no completado: {{auftragsnummer}}', body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>el pago en línea no se ha completado. Lo que le habíamos reservado vuelve a estar disponible. Aún puede pagar a través del enlace mientras todo esté disponible.</p>
<p>{{positionen}}</p>
<p>Encontrará todos los datos aquí: {{link}}</p>
<p>Un cordial saludo<br>{{absender}}</p>` },
    order_confirmed: { subject: 'Confirmado: {{auftragsnummer}}, {{titel}}', body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>nos complace confirmarle:</p>
<p>{{positionen}}</p>
<p>{{antwort}}</p>
<p>{{zahlung}}</p>
<p>{{uebergabe}}</p>
<p>Encontrará todos los datos aquí: {{link}}</p>
<p>Un cordial saludo<br>{{absender}}</p>` },
    order_declined: { subject: 'Su solicitud {{auftragsnummer}}: {{titel}}', body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>lamentablemente no podemos ofrecerle <b>{{titel}}</b>.</p>
<p>{{antwort}}</p>
<p>Un cordial saludo<br>{{absender}}</p>` },
    order_cancelled: { subject: 'Cancelado: {{auftragsnummer}}', body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>se ha cancelado lo siguiente de su pedido:</p>
<p>{{storniert}}</p>
<p>{{erstattung}}</p>
<p>Encontrará todos los datos aquí: {{link}}</p>
<p>Un cordial saludo<br>{{absender}}</p>` },
  },
};

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);
const pre = (s) => (s ? `<p>${esc(s).replace(/\n/g, '<br>')}</p>` : '');
const link = (url, label = url) => `<a href="${esc(url)}">${esc(label)}</a>`;

/** Positionen aller Aufträge; mehrere: je Auftrag mit Nummer und Stand */
function positionsHtml(all, lang) {
  const T = (key, vars) => i18n.t(lang, key, vars);
  const item = (p) => `<b>${p.url ? link(p.url, p.title) : esc(p.title)}</b>${p.when ? `<br>${esc(p.when)}` : ''}${p.lines.length > 1 ? p.lines.map((l) => `<br>${esc(l.label)}: ${esc(pages.money(l.total_cents, lang))}`).join('') : ''}<br>${esc(p.total_text)}, ${esc(p.status_text)}`;
  return all.map((o) => [
    all.length > 1 ? `<p><b>${esc(T('cart.order'))} ${esc(o.number)}</b>: ${esc(T(`booking.status.${o.status}`))}</p>` : '',
    ...o.positions.map((p) => `<p>${item(p)}</p>`),
    o.positions.length > 1 ? `<p><b>${esc(T('form.total'))}: ${esc(o.total_text)}</b></p>` : '',
  ].join('')).join('');
}

function values(o, all, lang, { hint = null, due = null, ended = [], refundOnline = 0, refundManual = 0, extra = {} } = {}) {
  const T = (key, vars) => i18n.t(lang, key, vars);
  const money = (c) => i18n.money(c, config.currency, lang);
  const admin = orders.adminUrl(o);
  return {
    text: { vorname: o.first_name, nachname: o.last_name, firma: o.company || '', email: o.email || '', telefon: o.phone || '', auftragsnummer: o.number, titel: o.title, summe: o.total_text,
      rechnungsnummer: extra.rechnungsnummer || '', rechnungsbetrag: extra.rechnungsbetrag || '', faellig_am: extra.faellig_am || '' },
    html: {
      positionen: positionsHtml(all, lang), storniert: ended.map((p) => `<p><b>${esc(p.title)}</b>${p.when ? `<br>${esc(p.when)}` : ''}</p>`).join(''),
      erstattung: [refundOnline ? T('manage.change.refund_online', { amount: money(refundOnline) }) : null, refundManual ? T('manage.change.refund_manual', { amount: money(refundManual) }) : null].filter(Boolean).map((s) => `<p>${esc(s)}</p>`).join(''),
      zahlung: due ? `<p>${esc(T('msg.pay_online', { amount: money(due) }))} ${link(`${o.url}#bezahlen`)}</p>` : '', uebergabe: hint || '',
      antwort: pre(o.positions.map((p) => p.reply).filter(Boolean).join('\n')), nachricht: pre(o.message), link: link(o.url), zahlungsinfo: (extra.html && extra.html.zahlungsinfo) || '', link_verwaltung: admin ? link(config.publicUrl + admin) : '',
    },
  };
}

const SAMPLE = {
  id: 'beispiel', pay_options: 'both', number: 'A-2026-00042', first_name: 'Maria', last_name: 'Muster', company: 'Muster GmbH', email: 'maria@example.com', phone: '+43 1 234567', message: 'Bitte vegetarisch.', items: [], status: 'confirmed',
  title: 'Seminar, 2 × Kochbuch', url: `${config.publicUrl}/auftrag/beispiel`, total_text: '€ 298,00',
  positions: [{ title: 'Seminar', when: '09.03.2027', lines: [], total_text: '€ 240,00', status_text: 'Bestätigt', url: `${config.publicUrl}/buchung/beispiel` }, { title: '2 × Kochbuch', when: null, lines: [], total_text: '€ 58,00', status_text: 'Bestellt', url: null, reply: 'Wir legen es für Sie bereit.' }],
};

const SET = {
  module: null, refType: 'order', placeholders: PLACEHOLDERS, templates: TEMPLATES, shipped: SHIPPED,
  async load(id, { staff, key, itemIds = [], refundOnline = 0, refundManual = 0, extra = {}, invoiceIds = [], attachPdf = false }) {
    const base = await orders.load(id);
    if (!base) return null;
    const lang = staff ? i18n.MAIN : i18n.pick(base.lang);
    const all = await pages.group(await orders.load(id, { lang }), lang);
    const o = all.find((x) => x.id === id);
    const whole = ['order_placed', 'staff_order'].includes(key);
    // Tickets mit QR-Code zu allem, was schon fest ist
    const attachments = attachPdf ? invoiceIds.map((x) => ({ type: 'invoice_pdf', invoice_id: x })) : [];
    if (key === 'order_placed') {
      for (const x of all) for (const it of x.items.filter((i) => i.kind === 'booking' && i.state === 'fixed')) if ((await require('../bookings/booking-tickets').list({ id: it.id })).length) attachments.push({ type: 'tickets_pdf', booking_id: it.id });
    }
    const payable = !staff && !o.waiting && (await orders.payable(o)) ? orders.dueOf(o) : null;
    return {
      to: o.email, lang, attachments,
      values: values(o, whole ? all.sort((a, b) => (b.id === id) - (a.id === id)) : [o], lang, { hint: await pages.handover(o.items, lang), due: payable, ended: o.positions.filter((p) => itemIds.includes(p.id)), refundOnline, refundManual, extra }),
    };
  },
  sample: (lang) => values(SAMPLE, [SAMPLE], lang, { due: 29800, hint: `<p>${esc(i18n.t(lang, 'cart.linked'))} …</p>`, ended: SAMPLE.positions, refundOnline: 29800, extra: { rechnungsnummer: 'R-2026-00042', rechnungsbetrag: '€ 298,00', faellig_am: '13.01.2027', html: { zahlungsinfo: '<p>…</p>' } } }),
};

function register() {
  const messages = require('../messages/messages.service');
  messages.registerTemplates(SET);
  const placed = async (id, userId = null) => {
    await messages.queueTemplate('order_placed', id, { userId });
    await messages.queueTemplate('staff_order', id);
  };
  // Mit Online-Zahlung erst, wenn bezahlt oder auf Rechnung gewechselt ist
  events.on('cart.placed', async ({ orderId, pending }) => { if (!pending) await placed(orderId); });
  events.on('order.confirmed', async ({ id, first, notify, userId }) => {
    if (!first) return;
    if (notify !== false) await messages.queueTemplate('order_placed', id, { userId });
    await messages.queueTemplate('staff_order', id);
  });
  events.on('order.expired', ({ id }) => messages.queueTemplate('order_expired', id));
  events.on('order.decided', ({ id, status, notify, userId }) => (notify ? messages.queueTemplate(status === 'confirmed' ? 'order_confirmed' : 'order_declined', id, { userId }) : null));
  events.on('order.items_cancelled', ({ id, itemIds, notify, userId, refundOnline, refundManual }) => (notify ? messages.queueTemplate('order_cancelled', id, { userId, context: { itemIds, refundOnline, refundManual } }) : null));
}

module.exports = { register };
