const i18n = require('../../lib/i18n');
const modules = require('../../lib/modules');
const outbox = require('../../lib/outbox');
const time = require('../../lib/time');
const { text } = require('../../lib/input');
const { isAddress } = require('../../lib/mailer');
const { ValidationError } = require('../../lib/errors');
const { withTransaction } = require('../../db/pool');
const repo = require('./vouchers.repository');
const pdf = require('./voucher-pdf');

// Gutschein per Mail (Modul messages: Absender, Fußzeile, Warteschlange). Das PDF wird beim Versand erzeugt.

const canSend = () => modules.isEnabled('messages');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** PDF des Gutscheins → { filename, content, contentType } */
async function pdfFile(voucherId) {
  const v = await repo.findById(voucherId);
  if (!v) throw Object.assign(new Error('Gutschein nicht gefunden'), { permanent: true, status: 404 });
  const layout = await require('../messages/messages.repository').settings();
  return { filename: pdf.pdfFilename(v), content: await pdf.voucherPdf(v, layout, await repo.settings()), contentType: 'application/pdf' };
}

/** Vorschlag für die Mail in der Sprache des Gutscheins: { to, subject, message } */
async function defaults(v) {
  const lang = i18n.pick(v.lang);
  const T = (key, vars) => i18n.t(lang, key, vars);
  const money = (c) => require('../bookings/bookings.service').money(c, lang);
  const layout = await require('../messages/messages.repository').settings();
  const value = v.kind === 'value' ? money(v.balance_cents)
    : v.discount_percent != null ? T('vpdf.discount_percent', { percent: require('./vouchers.service').percentText(v.discount_percent, lang) })
      : T('vpdf.discount_amount', { amount: money(v.discount_cents) });
  const valid = v.valid_until ? ` ${T('vmail.valid_until', { date: time.formatDate(v.valid_until, { lang }) })}` : '';
  return {
    to: v.recipient_email || '',
    subject: T('vmail.subject', { code: v.code }),
    message: T('vmail.body', { name: v.recipient_name ? ` ${v.recipient_name}` : '', value, code: v.code, valid, sender: layout.sender_name || '' }),
  };
}

/** Mail mit dem PDF einreihen. body: { to, subject, message } */
async function send(voucherId, body, user) {
  if (!canSend()) throw new ValidationError({ send: 'Zum Versenden muss das Modul Nachrichten eingeschaltet sein.' });
  const v = await repo.findById(voucherId);
  const errors = {};
  const to = text(body.to);
  const subject = text(body.subject);
  const message = text(body.message);
  if (!to || !isAddress(to)) errors.to = 'Bitte eine gültige E-Mail-Adresse angeben.';
  if (!subject) errors.subject = 'Bitte einen Betreff angeben.';
  else if (subject.length > 200) errors.subject = 'Höchstens 200 Zeichen.';
  if (!message) errors.message = 'Bitte einen Text angeben.';
  else if (message.length > 5000) errors.message = 'Höchstens 5000 Zeichen.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const render = require('../messages/render');
  const settings = await require('../messages/messages.repository').settings();
  const html = message.split(/\r?\n\s*\r?\n/).map((para) => `<p>${esc(para).replace(/\r?\n/g, '<br>')}</p>`).join('\n');
  await withTransaction(async (conn) => {
    await outbox.enqueue({
      channel: 'email', label: 'voucher', refType: 'voucher', refId: v.id, userId: user.id,
      payload: {
        to, subject, html: render.wrapMail(html, settings, i18n.pick(v.lang)),
        text: render.htmlToText(html + (settings.footer ? `<p>--</p>${settings.footer}` : '')),
        fromName: settings.sender_name || null, replyTo: settings.reply_to || null,
        attachments: [{ type: 'voucher_pdf', voucher_id: v.id }],
      },
    }, conn);
    await repo.update(conn, v.id, { sent_at: new Date() }, user.id);
  });
}

const sentList = (voucherId) => outbox.list({ refType: 'voucher', refId: voucherId, channel: 'email', limit: 20 });

module.exports = { canSend, pdfFile, defaults, send, sentList };
