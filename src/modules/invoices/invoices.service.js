const crypto = require('crypto');
const fs = require('fs/promises');
const config = require('../../config');
const i18n = require('../../lib/i18n');
const modules = require('../../lib/modules');
const time = require('../../lib/time');
const { text } = require('../../lib/input');
const { HttpError, ValidationError } = require('../../lib/errors');
const { withTransaction } = require('../../db/pool');
const files = require('../files');
const storage = require('../files/storage');
const bookingRepo = require('../bookings/bookings.repository');
const bookingService = require('../bookings/bookings.service');
const messagesRepo = require('../messages/messages.repository');
const { parseAmount, parseRate } = require('../pricing/pricing.service');
const repo = require('./invoices.repository');
const pdf = require('./invoice-pdf');

const isEnabled = () => modules.isEnabled('invoices');
const money = (c) => bookingService.money(c);

/* ---------- Einstellungen ---------- */

const getSettings = () => repo.settings();

const settingsToForm = (s) => ({
  vat_id: s.vat_id || '', bank_name: s.bank_name || '', iban: formatIban(s.iban), bic: s.bic || '',
  due_days: s.due_days == null ? '14' : String(s.due_days), note: s.note || '',
});

const formatIban = (iban) => (iban ? iban.replace(/(.{4})/g, '$1 ').trim() : '');

/** IBAN-Prüfsumme (Modulo 97) */
function validIban(iban) {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return false;
  const moved = iban.slice(4) + iban.slice(0, 4);
  const digits = moved.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let rest = 0;
  for (const d of digits) rest = (rest * 10 + Number(d)) % 97;
  return rest === 1;
}

async function saveSettings(body, user) {
  const errors = {};
  const v = {
    vat_id: text(body.vat_id), bank_name: text(body.bank_name), note: text(body.note),
    iban: text(body.iban) ? text(body.iban).replace(/\s+/g, '').toUpperCase() : null,
    bic: text(body.bic) ? text(body.bic).replace(/\s+/g, '').toUpperCase() : null,
  };
  if (v.vat_id && v.vat_id.length > 30) errors.vat_id = 'Höchstens 30 Zeichen.';
  if (v.bank_name && v.bank_name.length > 100) errors.bank_name = 'Höchstens 100 Zeichen.';
  if (v.iban && !validIban(v.iban)) errors.iban = 'Diese IBAN ist ungültig (Prüfsumme oder Aufbau).';
  if (v.bic && !/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(v.bic)) errors.bic = 'Ein BIC hat 8 oder 11 Zeichen, z. B. BKAUATWW.';
  if (v.note && v.note.length > 2000) errors.note = 'Höchstens 2000 Zeichen.';
  const days = text(body.due_days);
  if (!days || !/^\d+$/.test(days) || Number(days) > 365) errors.due_days = 'Bitte eine Zahl von 0 bis 365 angeben (0 = sofort).';
  else v.due_days = Number(days);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  await repo.saveSettings(v, user.id);
}

/** Was für eine gültige Rechnung noch fehlt (aus beiden Einstellungen) → ['…'] */
async function missingSellerData() {
  const [m, s] = await Promise.all([messagesRepo.settings(), repo.settings()]);
  const out = [];
  if (!m.sender_name) out.push('Name des Absenders (Nachrichten → Absender und Layout)');
  if (!m.address) out.push('Absenderzeilen mit Anschrift (Nachrichten → Absender und Layout)');
  if (!s.vat_id) out.push('UID-Nummer (Rechnungen → Einstellungen)');
  if (!s.iban) out.push('IBAN (Rechnungen → Einstellungen)');
  return out;
}

/* ---------- Rechnung aufbauen ---------- */

/** Positionen aus den eingefrorenen Positionen der Buchung; lang: Sprache der Buchung */
function linesFromBooking(items, lang = i18n.MAIN) {
  const T = (key, vars) => i18n.t(lang, key, vars);
  return items.map((it) => {
    const qty = it.unit === 'flat' ? 1 : it.persons || 1;
    const extra = [it.location_name, it.unit === 'day' ? T('summary.days', { n: it.quantity }) : it.unit === 'hour' ? T('summary.hours', { n: lang === 'en' ? String(it.quantity) : String(it.quantity).replace('.', ',') }) : null].filter(Boolean).join(', ');
    const group = it.price_group_label && !String(it.label).includes(it.price_group_label) ? ` – ${it.price_group_label}` : '';
    return {
      id: crypto.randomUUID(),
      label: `${it.label}${group}${extra ? ` (${extra})` : ''}`.slice(0, 500),
      quantity: qty,
      unit_gross_cents: it.total_cents % qty === 0 ? it.total_cents / qty : null,
      gross_cents: it.total_cents,
      tax_rate: it.tax_rate == null ? 0 : Number(it.tax_rate),
    };
  });
}

function totals(items) {
  const taxes = pdf.taxesOf(items);
  return {
    gross_cents: taxes.reduce((s, t) => s + t.gross, 0),
    net_cents: taxes.reduce((s, t) => s + t.net, 0),
    tax_cents: taxes.reduce((s, t) => s + t.tax, 0),
  };
}

/** Absender und Zahlung aus den aktuellen Einstellungen (Abschrift in der Rechnung) */
async function sellerSnapshot() {
  const [m, s] = await Promise.all([messagesRepo.settings(), repo.settings()]);
  return {
    seller: { seller_name: m.sender_name || '', seller_address: m.address || null, seller_vat_id: s.vat_id || null, bank_name: s.bank_name || null, iban: s.iban || null, bic: s.bic || null },
    layout: { logo_file_id: m.logo_file_id || null, footer: m.footer || null, note: s.note || null },
    dueDays: s.due_days == null ? 14 : s.due_days,
  };
}

const recipientOf = (b) => ({
  recipient_company: b.company || null, recipient_name: `${b.first_name} ${b.last_name}`, recipient_street: b.street || null,
  recipient_postal_code: b.postal_code || null, recipient_city: b.city || null, recipient_country: b.country || null,
  recipient_vat_id: b.vat_id || null, recipient_email: b.email || null,
});
const RECIPIENT_FIELDS = Object.keys(recipientOf({}));

/**
 * Rechnung in der Transaktion anlegen: Nummer ziehen, PDF erzeugen und als private Datei ablegen.
 * base: Felder der Rechnung ohne id/number/Beträge; items: Positionen. → Rechnung
 */
async function issue(conn, base, items, layout, userId) {
  const today = time.todayIn(config.timezone);
  const year = today.slice(0, 4);
  const n = await bookingRepo.nextNumber(conn, 'invoice', year);
  const inv = {
    ...base, ...totals(items), id: crypto.randomUUID(), currency: base.currency || config.currency, invoice_date: today,
    number: `${config.invoice.numberPrefix}-${year}-${String(n).padStart(5, '0')}`, created_by_user_id: userId || null,
  };
  if (inv.kind === 'invoice' && base.dueDays != null) inv.due_date = time.addDays(today, base.dueDays);
  delete inv.dueDays;
  delete inv.pdfExtra;
  // pdfExtra: nur fürs PDF, z. B. Nummer und Datum der stornierten Rechnung
  const buffer = await pdf.invoicePdf({ ...inv, ...(base.pdfExtra || {}) }, items, layout);
  inv.pdf_file_id = await files.createDocument({ buffer, size: buffer.length, originalname: pdf.pdfFilename(inv), mimetype: 'application/pdf' }, userId || null, { conn });
  await repo.insert(conn, inv, items);
  return inv;
}

/**
 * Rechnung zu einer bestätigten Buchung. Wirft ValidationError, wenn das nicht geht
 * (nicht bestätigt, Preis offen, nichts zu zahlen, Angaben des Absenders fehlen, schon vorhanden). → Rechnung
 */
async function createForBooking(bookingId, userId = null) {
  if (!isEnabled()) throw new ValidationError({ invoice: 'Das Modul Rechnungen ist ausgeschaltet.' });
  const b = await bookingRepo.findById(bookingId);
  if (!b) throw new HttpError(404, 'Buchung nicht gefunden');
  const problem = await createProblem(b);
  if (problem) throw new ValidationError({ invoice: problem });
  return withTransaction(async (conn) => {
    await repo.lockBooking(conn, b.id);
    if ((await repo.activeForBooking(b.id, conn)).some((i) => i.purpose === 'booking'))
      throw new ValidationError({ invoice: 'Zu dieser Buchung gibt es schon eine gültige Rechnung.' });
    return issueForBooking(conn, b, userId);
  });
}

/** Rechnung über die (aktuellen) Positionen einer Buchung in der Transaktion ausstellen → Rechnung */
async function issueForBooking(conn, b, userId) {
  const items = await bookingRepo.itemsFor(b.id, conn);
  const { seller, layout, dueDays } = await sellerSnapshot();
  // Rechnung in der Sprache der Buchung (Titel der Veranstaltung übersetzt, wo vorhanden)
  const lang = i18n.pick(b.lang);
  let eventTitle = b.event_title;
  if (lang !== i18n.MAIN) {
    const ev = (await require('../events/events.service').tr.forLang([b.event_id], lang))[b.event_id];
    if (ev && ev.title) eventTitle = ev.title;
  }
  return issue(conn, {
    kind: 'invoice', purpose: 'booking', booking_id: b.id, ...recipientOf(b), ...seller, dueDays,
    service_from: b.first_date, service_to: b.last_date, booking_number: b.number, event_title: eventTitle, currency: b.currency,
    payment_note: paidNote(b, lang), lang,
    // Mit Wertgutschein bezahlter Teil (Rabattcodes stehen als Position in den Positionen)
    voucher_code: b.voucher_cents > 0 ? b.voucher_code : null, voucher_cents: b.voucher_cents > 0 ? b.voucher_cents : 0,
  }, linesFromBooking(items, lang), layout, userId);
}

/** Vermerk für eine schon bezahlte Buchung (z. B. online beim Buchen), statt der Bitte um Überweisung */
function paidNote(b, lang = i18n.MAIN) {
  if (b.payment_status !== 'paid') return null;
  const when = b.paid_at ? i18n.t(lang, 'inv.paid_on', { date: new Date(b.paid_at).toLocaleDateString(i18n.locale(lang), { timeZone: config.timezone, day: '2-digit', month: '2-digit', year: 'numeric' }) }) : '';
  const how = b.payment_method === 'online' ? i18n.t(lang, 'inv.paid_online', { provider: bookingService.paymentLabel(b) })
    : b.payment_method === 'voucher' && b.voucher_code ? i18n.t(lang, 'inv.paid_voucher', { code: b.voucher_code }) : '';
  return i18n.t(lang, 'inv.paid_note', { details: when + how }).slice(0, 255);
}

/** Warum zu einer Buchung (noch) keine Rechnung möglich ist, oder null */
async function createProblem(b) {
  if (b.status !== 'confirmed') return 'Rechnungen gibt es nur zu bestätigten Buchungen.';
  if (b.payment_method === 'external') return 'Abrechnung außerhalb: Rechnungen schreibt die Verwaltung selbst.';
  if (b.total_cents == null) return 'Der Preis ist noch offen.';
  if (!(b.total_cents > 0)) return 'Für diese Buchung ist nichts zu zahlen.';
  const missing = await missingSellerData();
  if (missing.length) return `Für eine gültige Rechnung fehlen noch: ${missing.join(', ')}.`;
  return null;
}

/** Storno-Rechnung zu einer Rechnung in der Transaktion → Storno-Rechnung */
async function cancelInConn(conn, original, userId) {
  if (original.kind !== 'invoice' || original.cancelled_by_id) throw new ValidationError({ invoice: `Die Rechnung ${original.number} ist bereits storniert.` });
  const items = (await repo.itemsFor([original.id], conn)).map((it) => ({
    id: crypto.randomUUID(), label: it.label, quantity: it.quantity,
    unit_gross_cents: it.unit_gross_cents == null ? null : -it.unit_gross_cents, gross_cents: -it.gross_cents, tax_rate: it.tax_rate,
  }));
  const { seller, layout } = await sellerSnapshot();
  const booking = await bookingRepo.findById(original.booking_id);
  const base = {
    lang: i18n.pick(booking && booking.lang),
    kind: 'cancellation', purpose: original.purpose, booking_id: original.booking_id, cancels_invoice_id: original.id,
    ...Object.fromEntries(RECIPIENT_FIELDS.map((f) => [f, original[f]])), ...seller,
    service_from: original.service_from, service_to: original.service_to, booking_number: original.booking_number,
    event_title: original.event_title, currency: original.currency,
    pdfExtra: { cancels_number: original.number, cancels_date: original.invoice_date },
  };
  const storno = await issue(conn, base, items, layout, userId);
  await repo.markCancelled(conn, original.id, storno.id);
  return storno;
}

/** Eine Rechnung stornieren (ohne die Buchung zu ändern), z. B. für eine Korrektur → Storno-Rechnung */
async function cancelInvoice(invoiceId, user) {
  const inv = await repo.findById(invoiceId);
  if (!inv) throw new HttpError(404, 'Rechnung nicht gefunden');
  return withTransaction(async (conn) => {
    await repo.lockBooking(conn, inv.booking_id);
    const fresh = await repo.findById(invoiceId, conn);
    return cancelInConn(conn, fresh, user.id);
  });
}

/* ---------- Stornierung der Buchung ---------- */

/** Daten für die Felder „Stornogebühr“ im Formular Stornieren, oder null ohne gültige Rechnung */
async function cancelData(booking) {
  if (!isEnabled()) return null;
  const actives = await repo.activeForBooking(booking.id);
  if (!actives.length) return null;
  const items = await repo.itemsFor(actives.map((i) => i.id));
  const rates = [...new Set(items.map((it) => it.tax_rate))].sort((a, b) => b - a);
  return {
    numbers: actives.map((i) => i.number), total: actives.reduce((s, i) => s + i.gross_cents, 0),
    rates: [...new Set([...rates, 0])], defaultRate: rates[0] != null ? rates[0] : config.defaultTaxRate,
  };
}

// Rechnungen, die eine Stornierung erzeugt hat; der Auslöser booking.cancelled verschickt sie
const createdOnCancel = new Map();

/**
 * In der Transaktion der Stornierung: gültige Rechnungen stornieren, Gebühr verrechnen.
 * by booker (selbst storniert über den Link): ohne Gebühr, user null
 */
async function onCancel(conn, booking, body, user, { by = 'admin' } = {}) {
  if (!isEnabled()) return;
  if (by === 'booker') body = {};
  const userId = user ? user.id : null;
  await repo.lockBooking(conn, booking.id);
  const actives = await repo.activeForBooking(booking.id, conn);
  createdOnCancel.delete(booking.id);
  if (!actives.length) return;
  const fee = parseAmount(body.cancel_fee);
  if (fee.value && !require('../../lib/access').can(user, 'invoices', 'write')) throw new ValidationError({ cancel_fee: 'Für eine Stornogebühr fehlt Ihnen das Recht „Rechnungen bearbeiten“.' });
  if (fee.error) throw new ValidationError({ cancel_fee: `Stornogebühr: ${fee.error}` });
  const total = actives.reduce((s, i) => s + i.gross_cents, 0);
  if (fee.value && fee.value > total) throw new ValidationError({ cancel_fee: `Die Stornogebühr darf höchstens ${money(total)} betragen.` });
  let rate = null;
  if (fee.value) {
    const r = parseRate(body.cancel_fee_rate);
    if (r.error) throw new ValidationError({ cancel_fee: `Stornogebühr: ${r.error}` });
    rate = r.value;
    const problem = (await missingSellerData()).length ? 'Für die Rechnung über die Stornogebühr fehlen Angaben des Absenders (siehe Rechnungen).' : null;
    if (problem) throw new ValidationError({ cancel_fee: problem });
  }
  const created = [];
  for (const inv of actives) created.push(await cancelInConn(conn, inv, userId));
  if (fee.value) {
    const first = actives[0];
    // Soweit der Wertgutschein die Gebühr deckt, wird sie von ihm einbehalten (siehe bookings.cancel)
    const fromVoucher = bookingService.voucherFeeShare(booking, fee.value);
    const covered = booking.payment_status === 'paid' || fromVoucher >= fee.value;
    const { seller, layout, dueDays } = await sellerSnapshot();
    created.push(await issue(conn, {
      kind: 'invoice', purpose: 'fee', booking_id: booking.id, ...Object.fromEntries(RECIPIENT_FIELDS.map((f) => [f, first[f]])), ...seller, dueDays,
      service_from: first.service_from, service_to: first.service_to, booking_number: first.booking_number, event_title: first.event_title, currency: first.currency,
      // Schon bezahlt: Gebühr wird vom bezahlten Betrag einbehalten, keine Überweisung nötig
      payment_note: covered ? i18n.t(booking.lang, 'inv.fee_note') : null, lang: i18n.pick(booking.lang),
      voucher_code: fromVoucher && !covered ? booking.voucher_code : null, voucher_cents: covered ? 0 : fromVoucher,
    }, [{
      id: crypto.randomUUID(), label: i18n.t(booking.lang, 'inv.fee_label', { n: first.booking_number }), quantity: 1, unit_gross_cents: fee.value, gross_cents: fee.value, tax_rate: rate,
    }], layout, userId));
    // Die Gebühr ist zu zahlen (außer es wurde schon bezahlt; dann ist die Differenz zu erstatten)
    if (!covered) await bookingRepo.update(conn, booking.id, { payment_status: 'open' }, userId);
  }
  createdOnCancel.set(booking.id, created.map((i) => i.id));
}

// Rechnungen, die eine Änderung der Summe erzeugt hat; der Auslöser booking.changed verschickt sie
const createdOnChange = new Map();

/**
 * In der Transaktion: Person storniert, die Summe ist kleiner. Gültige Rechnung über die Buchung stornieren
 * und eine neue über die übrigen Positionen ausstellen (nichts mehr zu zahlen: keine neue).
 */
async function onReduce(conn, booking, { newTotal, user }) {
  if (!isEnabled()) return;
  await repo.lockBooking(conn, booking.id);
  const actives = (await repo.activeForBooking(booking.id, conn)).filter((i) => i.purpose === 'booking');
  createdOnChange.delete(booking.id);
  if (!actives.length) return;
  const userId = user ? user.id : null;
  const created = [];
  for (const inv of actives) created.push(await cancelInConn(conn, inv, userId));
  if (newTotal > 0) created.push(await issueForBooking(conn, { ...booking, total_cents: newTotal }, userId));
  createdOnChange.set(booking.id, created.map((i) => i.id));
}

/* ---------- E-Mail ---------- */

/** Bitte um Zahlung (HTML) für Rechnungen mit offenem Betrag; lang: Sprache der Buchung */
function paymentInfo(invoices, settings, paid, lang = i18n.MAIN) {
  // Zu zahlen: Betrag der Rechnung minus mit Wertgutschein bezahlt
  const open = (i) => i.gross_cents - (i.voucher_cents || 0);
  const due = invoices.filter((i) => i.kind === 'invoice' && open(i) > 0);
  if (!due.length) return '';
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Text maskieren, dann die Werte (schon HTML) einsetzen
  const html = (key, vars) => esc(i18n.t(lang, key)).replace(/\{([a-z_]+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m));
  if (paid && invoices.every((i) => i.kind === 'invoice' && i.purpose === 'booking')) return `<p>${html('inv.mail.paid', {})}</p>`;
  if (paid) return `<p>${html('inv.mail.offset', {})}</p>`;
  return due.map((i) => {
    const when = i.due_date && i.due_date !== i.invoice_date ? html('inv.pdf.due_until', { date: `<b>${esc(time.formatDate(i.due_date, { lang }))}</b>` }) : html('inv.pdf.due_now', {});
    const account = settings.iban ? html('inv.mail.account', { iban: esc(formatIban(settings.iban)) }) + (settings.bic ? html('inv.mail.bic', { bic: esc(settings.bic) }) : '') : '';
    return `<p>${html(i.purpose === 'fee' ? 'inv.mail.transfer_fee' : 'inv.mail.transfer', { amount: `<b>${esc(bookingService.money(open(i), lang))}</b>`, when, account, ref: `<b>${esc(i.number)}</b>` })}</p>`;
  }).join('');
}

/**
 * Mail zu Rechnungen in die Warteschlange (über das Modul messages).
 * invoices: Zeilen derselben Buchung; mit Storno-Rechnung die Vorlage invoice_cancellation. → id oder null
 */
async function queueMail(invoices, userId = null) {
  if (!invoices.length || !modules.isEnabled('messages')) return null;
  const messages = require('../messages/messages.service');
  const storno = invoices.filter((i) => i.kind === 'cancellation');
  const main = storno.length ? storno : invoices;
  const b = await bookingRepo.findById(invoices[0].booking_id);
  const lang = i18n.pick(b && b.lang);
  const settings = await repo.settings();
  const id = await messages.queueForBooking(storno.length ? 'invoice_cancellation' : 'invoice', invoices[0].booking_id, {
    userId, force: true, invoiceIds: invoices.map((i) => i.id),
    extra: {
      rechnungsnummer: main.map((i) => i.number).join(', '),
      rechnungsbetrag: bookingService.money(main.reduce((s, i) => s + i.gross_cents, 0), lang),
      faellig_am: main[0].due_date ? time.formatDate(main[0].due_date, { lang }) : '',
      html: { zahlungsinfo: paymentInfo(invoices, settings, b && b.payment_status === 'paid', lang) },
    },
  });
  if (id) await repo.markMailed(invoices.map((i) => i.id));
  return id;
}

/** Eine Rechnung (nochmals) senden */
async function sendInvoice(invoiceId, user) {
  const inv = await repo.findById(invoiceId);
  if (!inv) throw new HttpError(404, 'Rechnung nicht gefunden');
  const id = await queueMail([inv], user.id);
  if (!id) throw new ValidationError({ invoice: 'Die Mail ließ sich nicht einreihen (Nachrichten ausgeschaltet oder keine E-Mail-Adresse).' });
}

/* ---------- Auslöser ---------- */

/** Automatisch bei der Bestätigung: Rechnung erstellen und (falls gewünscht) senden */
async function autoCreate(bookingId, { notify = true, userId = null } = {}) {
  if (!isEnabled()) return;
  const b = await bookingRepo.findById(bookingId);
  if (!b || b.status !== 'confirmed' || !(b.total_cents > 0)) return;
  let inv;
  try {
    inv = await createForBooking(bookingId, userId);
  } catch (err) {
    if (err instanceof ValidationError) {
      console.warn(`Keine Rechnung für Buchung ${b.number}: ${Object.values(err.errors).join(' ')}`);
      return;
    }
    throw err;
  }
  if (notify !== false) await queueMail([inv], userId);
}

const handlers = {
  async 'booking.created'({ id, status, notify, userId }) {
    if (status === 'confirmed') await autoCreate(id, { notify, userId });
  },
  async 'booking.confirmed'({ id, notify, userId }) {
    await autoCreate(id, { notify, userId });
  },
  async 'booking.changed'({ id, notify, userId }) {
    const ids = createdOnChange.get(id);
    createdOnChange.delete(id);
    if (!ids || !ids.length || notify === false) return;
    const all = await repo.forBooking(id);
    await queueMail(all.filter((i) => ids.includes(i.id)), userId);
  },
  async 'booking.cancelled'({ id, notify, userId }) {
    const ids = createdOnCancel.get(id);
    createdOnCancel.delete(id);
    if (!ids || !ids.length || notify === false) return;
    const all = await repo.forBooking(id);
    await queueMail(all.filter((i) => ids.includes(i.id)), userId);
  },
};

/* ---------- PDF und Liste ---------- */

/** Gespeichertes PDF einer Rechnung → { filename, content } */
async function pdfFile(invoiceId) {
  const inv = await repo.findById(invoiceId);
  if (!inv || !inv.pdf_file_id) throw new HttpError(404, 'Rechnung nicht gefunden');
  const f = await files.findById(inv.pdf_file_id);
  if (!f) throw new HttpError(404, 'Rechnung nicht gefunden');
  const b = await bookingRepo.findById(inv.booking_id);
  return { filename: pdf.pdfFilename(inv, b && b.lang), content: await fs.readFile(storage.absolutePath(f.storage_key)), invoice: inv };
}

/** Zeitraum aus der Abfrage (TT.MM.JJJJ oder JJJJ-MM-TT) → { from, to, errors } */
function readRange(query) {
  const errors = {};
  const out = {};
  for (const k of ['from', 'to']) {
    const raw = text(query[k]);
    if (!raw) { out[k] = null; continue; }
    const d = time.parseDate(raw);
    if (!d) errors[k] = 'Bitte ein Datum wie 01.01.2026 angeben.';
    out[k] = d || null;
  }
  return { ...out, errors };
}

const list = (filter) => repo.list(filter);

async function getInvoice(id) {
  const inv = await repo.findById(id);
  if (!inv) throw new HttpError(404, 'Rechnung nicht gefunden');
  return inv;
}

/* ---------- Export für die Buchhaltung ---------- */

/** CSV für Excel (Semikolon, Dezimalkomma, UTF-8 mit BOM): eine Zeile je Rechnung und Steuersatz */
async function exportCsv({ from, to }) {
  const invoices = await repo.list({ from, to, limit: 100000 });
  invoices.sort((a, b) => (a.invoice_date === b.invoice_date ? a.number.localeCompare(b.number) : a.invoice_date.localeCompare(b.invoice_date)));
  const items = await repo.itemsFor(invoices.map((i) => i.id));
  const byInvoice = new Map();
  for (const it of items) (byInvoice.get(it.invoice_id) || byInvoice.set(it.invoice_id, []).get(it.invoice_id)).push(it);
  const amount = (c) => (c / 100).toFixed(2).replace('.', ',');
  // Gegen Formeln in Tabellen: Text, der mit = + - @ beginnt, bekommt ein Hochkomma
  const cell = (v) => {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ['Rechnungsnummer', 'Rechnungsdatum', 'Art', 'Storno zu', 'Buchung', 'Veranstaltung', 'Leistung von', 'Leistung bis',
    'Firma', 'Name', 'Land', 'UID Empfänger', 'Steuersatz', 'Netto', 'USt.', 'Brutto', 'Währung', 'Fällig', 'Zahlung (Buchung)', 'Gutschein', 'Mit Gutschein bezahlt'];
  const kind = (i) => (i.kind === 'cancellation' ? 'Storno-Rechnung' : i.purpose === 'fee' ? 'Stornogebühr' : 'Rechnung');
  const rows = [];
  for (const i of invoices) {
    const taxes = pdf.taxesOf(byInvoice.get(i.id) || []);
    for (const t of taxes) {
      rows.push([
        cell(i.number), time.formatDate(i.invoice_date), kind(i), cell(i.cancels_number || ''), cell(i.booking_number), cell(i.event_title),
        time.formatDate(i.service_from), time.formatDate(i.service_to), cell(i.recipient_company || ''), cell(i.recipient_name),
        i.recipient_country || '', cell(i.recipient_vat_id || ''), String(t.rate).replace('.', ','), amount(t.net), amount(t.tax), amount(t.gross),
        i.currency, time.formatDate(i.due_date), bookingService.PAYMENT_STATUSES[i.payment_status] || i.payment_status,
        // Je Rechnung einmal (erste Zeile), nicht je Steuersatz
        cell(i.voucher_code || ''), i.voucher_cents && t === taxes[0] ? amount(i.voucher_cents) : '',
      ].join(';'));
    }
  }
  return '﻿' + [head.join(';'), ...rows].join('\r\n') + '\r\n';
}

/* ---------- Abschnitte in der Buchung ---------- */

async function adminData(booking) {
  const invoices = await repo.forBooking(booking.id);
  const canCreate = booking.status === 'confirmed' && !invoices.some((i) => i.kind === 'invoice' && i.purpose === 'booking' && !i.cancelled_by_id);
  return {
    bookingId: booking.id, invoices, canCreate,
    problem: canCreate ? await createProblem(booking) : null,
    mail: modules.isEnabled('messages'),
  };
}

async function publicData(booking) {
  const invoices = await repo.forBooking(booking.id);
  return invoices.length ? { invoices } : null;
}

module.exports = {
  isEnabled, getSettings, settingsToForm, saveSettings, missingSellerData, createForBooking, cancelInvoice, cancelData, onCancel, onReduce,
  sendInvoice, handlers, pdfFile, getInvoice, readRange, list, exportCsv, adminData, publicData, formatIban, TITLES: pdf.TITLES,
};
