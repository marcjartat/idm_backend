const crypto = require('crypto');
const { withTransaction } = require('../../db/pool');
const repo = require('./products.repository');
const stock = require('./stock');
const extensions = require('./extensions');
const files = require('../files');
const noteTr = require('../../lib/note-tr');
const { text, int, lengthErrors } = require('../../lib/input');
const { richText } = require('../../lib/richtext');
const { HttpError, ValidationError } = require('../../lib/errors');

const KINDS = { goods: 'Ware: wird verbraucht, z. B. Mittagessen', loan: 'Leihgegenstand: kommt zurück, z. B. Beamer', service: 'Dienstleistung, z. B. Technikbetreuung' };
const KIND_LABELS = { goods: 'Ware', loan: 'Leihgegenstand', service: 'Dienstleistung' };
const BOOKING = { direct: 'Gilt gleich mit der Buchung', request: 'Nur auf Anfrage: Das Team sagt einzeln zu' };
const COUNTING = { choice: 'Menge wählbar', once: 'Einmal: nur ja oder nein', persons: 'Für alle Personen: so oft wie Personen dabei sind' };

const tr = require('../../lib/translations').create({ table: 'product_translations', idColumn: 'product_id', fields: { name: { max: 200 }, text: { richtext: true } } });

const isGoods = (v) => v.kind === 'goods';

/** „Noch verfügbar“ bei Ware, sonst der Bestand; null = unbegrenzt */
async function available(p) {
  if (p.stock == null || !isGoods(p)) return p.stock;
  return p.stock - (await stock.used([p], null))[p.id];
}

function read(body) {
  const errors = {};
  const v = { name: text(body.name), text: richText(body.text), kind: body.kind, booking_mode: BOOKING[body.booking_mode] ? body.booking_mode : 'direct', sell_single: body.sell_single === '1' ? 1 : 0, counting: COUNTING[body.counting] ? body.counting : 'choice', group_id: text(body.group_id), is_active: body.is_active === '1' ? 1 : 0 };
  if (!v.name) errors.name = 'Bitte einen Namen angeben.';
  Object.assign(errors, lengthErrors(v, { name: 200 }));
  if (v.text && Buffer.byteLength(v.text) > 65535) errors.text = 'Der Text ist zu lang.';
  if (!KINDS[v.kind]) errors.kind = 'Bitte wählen.';
  if (v.sell_single && v.kind === 'service') errors.sell_single = 'Dienstleistungen gibt es nur als Zusatz.';
  for (const [f, min] of [['stock', 0], ['max_quantity', 1], ['sort_order', 0]]) {
    const n = int(body[f], { min, max: 1000000 });
    if (n.error) errors[f] = n.error;
    v[f] = n.value;
  }
  if (v.counting !== 'choice') v.max_quantity = null;
  return { v, errors };
}

const str = (x) => (x == null ? '' : String(x));
const toForm = async (p) => {
  const free = str(await available(p));
  return {
    name: p.name, text: str(p.text), kind: p.kind, booking_mode: p.booking_mode, sell_single: p.sell_single ? '1' : '', counting: p.counting, group_id: str(p.group_id), is_active: p.is_active ? '1' : '',
    stock: free, stock_was: free, max_quantity: str(p.max_quantity), sort_order: str(p.sort_order),
  };
};

async function getOr404(id) {
  const p = await repo.find(id);
  if (!p) throw new HttpError(404, 'Produkt nicht gefunden');
  return p;
}

async function save(id, body, user) {
  const old = id ? await getOr404(id) : null;
  const { v, errors } = read(body);
  if (v.group_id && !(await repo.groups()).some((g) => g.id === v.group_id)) errors.group_id = 'Diese Gruppe gibt es nicht mehr.';
  const t = tr.read(body);
  const ext = await extensions.read(body, { entity: old });
  Object.assign(errors, t.errors, ext.errors);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (v.sort_order == null) v.sort_order = old ? old.sort_order : await repo.nextSort();
  const key = id || crypto.randomUUID();
  await withTransaction(async (conn) => {
    if (old) {
      await stock.lock(conn, [id]);
      const free = v.stock;
      // Nicht angefasst: der Bestand bleibt, auch wenn inzwischen etwas verkauft wurde
      if (str(free) === str(body.stock_was) && old.kind === v.kind) v.stock = old.stock;
      else if (free != null && isGoods(v)) v.stock = free + (await stock.used([{ id, kind: 'goods' }], null, { conn }))[id];
      await repo.update(conn, id, v, user.id);
    } else await repo.insert(conn, key, v, user.id);
    await tr.save(conn, key, t.values, user.id);
    await extensions.save(conn, key, ext.values);
  });
  return key;
}

async function remove(id) {
  const p = await getOr404(id);
  if (p.usage_count) throw new ValidationError({ delete: `„${p.name}“ steht in ${p.usage_count} Auftrag bzw. Aufträgen. Bitte stattdessen deaktivieren.` });
  await repo.remove(id);
  if (p.image_file_id) await files.deleteIfUnreferenced(p.image_file_id);
}

/** Bild ersetzen (upload) oder entfernen (null) */
async function setImage(id, upload, body, user) {
  const p = await getOr404(id);
  const alt = text(body.alt_text);
  if (upload && !alt) throw new ValidationError({ upload: 'Bitte einen Alternativtext angeben: Was ist auf dem Bild zu sehen?' });
  const fileId = upload ? await files.createImage(upload, user.id, { alt_text: alt }) : null;
  await repo.setImage(id, fileId, user.id);
  if (p.image_file_id) await files.deleteIfUnreferenced(p.image_file_id);
}

/** Zahlungsarten beim Einzelverkauf */
const PAYMENTS = { invoice: 'Auf Rechnung', online: 'Nur online', both: 'Online oder auf Rechnung' };
async function saveSettings(body, user) {
  if (!PAYMENTS[body.payment_options]) throw new ValidationError({ payment_options: 'Bitte wählen.' });
  await repo.saveSettings({ payment_options: body.payment_options }, user.id);
}

/* ---------- Gruppen ---------- */

async function saveGroup(id, body) {
  const label = text(body.label);
  if (!label || label.length > 100) throw new ValidationError({ label: 'Bitte einen Namen mit höchstens 100 Zeichen angeben.' });
  const t = noteTr.read(body, (l) => `label_${l}`, { base: label, max: 100 });
  const n = int(body.sort_order, { min: 0, max: 100000 });
  if (t.error || n.error) throw new ValidationError({ label: t.error || n.error });
  const all = await repo.groups();
  if (id && !all.some((g) => g.id === id)) throw new HttpError(404, 'Gruppe nicht gefunden');
  await repo.saveGroup(id || crypto.randomUUID(), { label, label_tr: t.json, sort_order: n.value == null ? all.reduce((m, g) => Math.max(m, g.sort_order), 0) + 10 : n.value });
}

module.exports = { PAYMENTS, saveSettings, KINDS, KIND_LABELS, BOOKING, COUNTING, tr, available, toForm, getOr404, save, remove, setImage, saveGroup };
