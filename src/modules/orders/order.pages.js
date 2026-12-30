// Seite eines Auftrags, der Zahlung und Storno selbst führt (flow.js): Verwaltung (/admin/orders/:id), Kund:innen (/auftrag/:token) und API.
// Einzelheiten einer Position (Teilnehmende, Zeitraum, Zusätze …) stehen auf der Seite ihres Moduls.
const config = require('../../config');
const i18n = require('../../lib/i18n');
const modules = require('../../lib/modules');
const access = require('../../lib/access');
const outbox = require('../../lib/outbox');
const { viewLocals } = require('../../lib/i18n-views');
const { HttpError } = require('../../lib/errors');
const service = require('./orders.service');
const repo = require('./orders.repository');
const kinds = require('./kinds');
const sections = require('./sections');
const addons = require('./addons');

const pagePath = (token) => `/auftrag/${token}`;
const pageUrl = (token) => (config.orderPageUrl ? config.orderPageUrl.replace('{token}', encodeURIComponent(token)) : `${config.publicUrl}${pagePath(token)}`);
const money = (cents, lang) => (cents == null ? i18n.t(lang, 'room.on_request') : i18n.money(cents, config.currency, lang));

/** Für die Seite einer Position: der Auftrag, zu dem sie gehört → { number, token, url } oder null (sie ist der ganze Auftrag) */
async function ref(row, lang) {
  if (row.pay_options == null) return null;
  const o = await repo.findById(row.order_id);
  return { number: o.number, token: o.access_token, url: pageUrl(o.access_token), text: i18n.t(lang, 'cart.part_of', { number: o.number }), link_text: i18n.t(lang, 'cart.to_order') };
}

/** Stand des ganzen Auftrags: pending | expired | requested | confirmed | declined | cancelled */
function statusOf(order) {
  const live = order.items.filter((i) => i.state !== 'ended');
  if (!live.length) return (order.items[0] && order.items[0].status) || 'cancelled';
  if (order.waiting) return order.hold_until ? 'pending' : 'expired';
  return live.every((i) => i.state === 'fixed') ? 'confirmed' : 'requested';
}
const STATUS = { pending: 'Wartet auf Zahlung', expired: 'Verfallen (nicht bezahlt)', requested: 'Angefragt', confirmed: 'Bestätigt', declined: 'Abgesagt', cancelled: 'Storniert' };

/** Hinweis zur Übergabe, wenn Produkte dabei sind (Text unter „Texte und Links“) → HTML oder null */
async function handover(items, lang) {
  if (!items.some((i) => i.kind === 'product' && i.state !== 'ended')) return null;
  const site = require('../site-content/site-content.service');
  return site.isEnabled() ? (await site.texts(lang)).product_handover || null : null;
}

/** Positionen mit eigener Seite und Preiszeilen */
async function positions(order, lang) {
  const out = [];
  for (const it of order.items) {
    const k = kinds.get(it.kind);
    // Position ohne eigenen Link ist der ganze Auftrag (einzeln gebucht)
    const token = k && k.pageUrl ? it.access_token || (order.managed ? null : order.access_token) : null;
    out.push({ ...it, token, url: token ? k.pageUrl(token) : null, lines: k ? await k.lines(it.id) : [], total_text: money(it.total_cents, lang) });
  }
  return out;
}

/** Gemeinsam abgeschickte Aufträge samt diesem, mit Positionen */
async function group(order, lang) {
  const out = [];
  for (const row of await repo.siblings(order)) {
    const o = await service.load(row.id, { lang });
    out.push({ ...o, status: statusOf(o), url: service.pageUrl(o), total_text: money(o.total_cents, lang), positions: await positions(o, lang) });
  }
  return out;
}

const lineOut = (l, lang) => ({ label: l.label, quantity: l.persons, total_cents: l.total_cents, total_text: money(l.total_cents, lang), tax_rate: l.tax_rate });

/** Auftrag für die API; linked: die anderen aus demselben Warenkorb */
async function toApi(order, lang) {
  const T = (key, vars) => i18n.t(lang, key, vars);
  const all = await group(order, lang);
  const o = all.find((x) => x.id === order.id);
  const [more, shown, hint] = await Promise.all([sections.apiData(o, lang), sections.public(o), handover(o.items, lang)]);
  const inv = shown.find((s) => s.name === 'invoices');
  const due = service.dueOf(o);
  const lines = o.positions.filter((p) => p.state !== 'ended').flatMap((p) => p.lines);
  if (more.payments) {
    const until = more.payments.hold_until;
    more.payments = { ...more.payments, text: until ? T('cart.held', { time: viewLocals(lang).formatDateTime(until) }) : o.waiting ? T('cart.expired') : null };
  }
  const entry = (x) => ({
    number: x.number, token: x.access_token, page_url: x.url, status: x.status, status_text: T(`booking.status.${x.status}`), total: { cents: x.total_cents, currency: x.currency, text: x.total_text },
    positions: x.positions.map((p) => ({
      id: p.id, kind: p.kind, title: p.title, when_text: p.when || null, status: p.status, status_text: p.status_text, reply: p.reply || null,
      total: { cents: p.total_cents, text: p.total_text }, lines: p.lines.map((l) => lineOut(l, lang)), token: p.token, page_url: p.url,
    })),
  });
  const external = o.payment_method === 'external';
  return {
    ...entry(o), lang: i18n.pick(o.lang), managed: o.managed,
    customer: { first_name: o.first_name, last_name: o.last_name, company: o.company, email: o.email, phone: o.phone, street: o.street, postal_code: o.postal_code, city: o.city, country: o.country, vat_id: o.vat_id },
    message: o.message, taxes: service.taxBreakdown(lines),
    voucher: o.voucher_code ? { code: o.voucher_code, amount_cents: o.voucher_cents } : null, due: { cents: due, text: due == null ? null : money(due, lang) },
    payment: o.payment_status === 'none' || external ? null : { status: o.payment_status, status_text: T(`booking.payment_status.${o.payment_status}`), method: o.payment_method, method_text: T(`booking.payment_method.${o.payment_method}`) },
    invoices: inv ? inv.data.invoices.map((i) => ({ number: i.number, kind: i.kind, date: i.invoice_date, gross_cents: i.gross_cents, cancelled: !!i.cancelled_by_id, pdf_url: `${config.publicUrl}/buchung/${o.access_token}/rechnung/${i.id}` })) : [],
    handover_text: hint, ...more, addons_open_note: addons.openNote(more.addons, lang),
    linked: all.filter((x) => x.id !== o.id).map(entry), linked_label: T('cart.linked'),
  };
}

/* ---------- Seite der Kund:innen ---------- */

const NOTICES = { paid: 'page.notice.paid', payment_pending: 'page.notice.payment_pending', payment_failed: 'page.notice.payment_failed', by_invoice: 'page.notice.by_invoice' };

async function renderPublic(req, res, { errors = {}, status = 200 } = {}) {
  const order = await service.byToken(req.params.token);
  if (!order.managed) return res.redirect(service.pagePath(order));
  const lang = i18n.pick(req.query.lang ? req.lang : order.lang);
  Object.assign(res.locals, viewLocals(lang));
  res.set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex');
  const all = await group(order, lang);
  const o = all.find((x) => x.id === order.id);
  res.status(status).render('orders/public', {
    title: `${i18n.t(lang, 'cart.order')} ${o.number}`, o, linked: all.filter((x) => x.id !== o.id), errors, token: o.access_token, due: service.dueOf(o), hint: await handover(o.items, lang), money: (c) => money(c, lang),
    notice: NOTICES[req.query.notice] ? i18n.t(lang, NOTICES[req.query.notice]) : null, noticeWarn: !['paid', 'by_invoice'].includes(req.query.notice), sections: await sections.public(o),
  });
}

/* ---------- Verwaltung ---------- */

const ADMIN_NOTICES = {
  confirm: 'Zugesagt.', decline: 'Abgesagt.', cancel: 'Storniert.', payment: 'Zahlungsstatus geändert.', invoice_switch: 'Bestätigt. Bezahlt wird auf Rechnung.', note: 'Notiz gespeichert.', action: 'Gespeichert.', addons: 'Zusätze geändert.',
  payment_checked: 'Status beim Zahlungsanbieter abgefragt.', refund: 'Erstattung eingereiht, sie wird beim Anbieter ausgeführt.', invoice: 'Rechnung erstellt.', invoice_cancelled: 'Rechnung storniert (Storno-Rechnung erstellt).', retry: 'Nachricht wird erneut versucht.', resent: 'Nachricht erneut eingereiht.', message: 'Nachricht eingereiht.',
};

/** Darf die Person alles sehen (level read) bzw. ändern (write), was in diesem Auftrag bzw. dieser Position steckt? */
function allowed(user, items, level) {
  return items.every((it) => { const k = kinds.get(it.kind); return k && access.can(user, k.area, level); });
}

async function adminOrder(req, id, level = 'read', itemId = null) {
  const order = await service.load(id);
  if (!order || !order.managed) throw new HttpError(404, 'Auftrag nicht gefunden');
  const items = itemId ? order.items.filter((i) => i.id === itemId) : order.items;
  if (!items.length) throw new HttpError(404, 'Position nicht gefunden');
  if (!allowed(req.user, items, level)) throw new HttpError(403, 'Dafür fehlt Ihnen das Recht.');
  return order;
}

async function renderAdmin(req, res, id, { errors = {}, status = 200 } = {}) {
  const order = await adminOrder(req, id);
  const write = access.can(req.user, 'orders', 'write') && allowed(req.user, order.items, 'write');
  const live = order.items.filter((i) => i.state !== 'ended');
  const mails = modules.isEnabled('messages');
  const all = await group(order, i18n.MAIN);
  const o = { ...all.find((x) => x.id === order.id) };
  o.positions = o.positions.map((p) => ({ ...p, admin_url: kinds.isOn(p.kind) && kinds.get(p.kind).pagePath ? kinds.get(p.kind).adminUrl(p.id) : null }));
  const refs = [['order', o.id], ...o.items.flatMap((i) => [['booking', i.id], ['room_request', i.id]])];
  const sent = mails ? (await Promise.all(refs.map(([refType, refId]) => outbox.list({ refType, refId, channel: 'email', limit: 50 })))).flat() : [];
  res.status(status).render('orders/show', {
    title: `Auftrag ${o.number}`, o, errors, write, live, statusText: STATUS[o.status], form: req.body || {},
    linked: all.filter((x) => x.id !== o.id).map((x) => ({ number: x.number, title: x.title, status_text: STATUS[x.status], url: service.adminUrl(x) })),
    // Zusätze werden an ihrer Position bearbeitet
    sections: (await sections.admin(order)).filter((s) => s.name !== 'addons' && access.can(req.user, s.name, 'read')),
    cancelSections: live.length && write ? (await sections.cancel(order)).filter((s) => access.can(req.user, s.name, 'write')) : [],
    due: service.dueOf(o), paymentLabel: service.paymentLabel(o), paymentStatuses: service.PAYMENT_STATUSES, taxes: service.taxBreakdown(o.positions.filter((p) => p.state !== 'ended').flatMap((p) => p.lines)),
    priceInput: o.total_cents == null ? '' : (o.total_cents / 100).toFixed(2).replace('.', ','),
    mails, entries: sent.sort((a, b) => new Date(b.created_at) - new Date(a.created_at)), outboxStatuses: outbox.STATUSES, notice: ADMIN_NOTICES[req.query.notice] || null, page: pagePath(o.access_token),
  });
}

module.exports = { pagePath, pageUrl, ref, statusOf, handover, group, toApi, renderPublic, renderAdmin, adminOrder, money };
