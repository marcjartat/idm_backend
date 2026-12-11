const crypto = require('crypto');
const { withTransaction } = require('../../db/pool');
const files = require('../files');
const repo = require('./events.repository');
const images = require('./images.repository');
const extensions = require('./extensions');
const { text, int, slugify, SLUG_RE } = require('../../lib/input');
const { richText, toPlainText } = require('../../lib/richtext');
const { MIN_PER_DAY } = require('../../lib/format');
const { parseTime } = require('../../lib/time');
const { HttpError, ValidationError } = require('../../lib/errors');

const i18n = require('../../lib/i18n');

const STATUSES = ['draft', 'published', 'archived'];

// Übersetzungen von Titel, Kurzbeschreibung und Beschreibung (Deutsch steht in events)
const tr = require('../../lib/translations').create({
  table: 'event_translations', idColumn: 'event_id',
  fields: { title: { max: 255 }, summary: { richtext: true }, description: { richtext: true, maxBytes: 16 * 1024 * 1024 } },
});
const ROLES = ['cover', 'gallery'];

/* ---------- Veranstaltung ---------- */

/** Liest das Formular. Relative Fristen werden in Tagen eingegeben und in Minuten gespeichert. */
function readEventInput(body) {
  const errors = {};
  const v = {};

  v.title = text(body.title);
  if (!v.title) errors.title = 'Bitte einen Titel angeben.';
  else if (v.title.length > 255) errors.title = 'Höchstens 255 Zeichen.';

  const slug = text(body.slug);
  v.slug = slug ? slug.toLowerCase() : null;
  if (v.slug && (!SLUG_RE.test(v.slug) || v.slug.length > 200))
    errors.slug = 'Nur Kleinbuchstaben, Ziffern und einzelne Bindestriche.';

  // Mehrzeilige Texte kommen aus dem Editor als HTML und werden bereinigt gespeichert
  v.summary = richText(body.summary);
  v.description = richText(body.description);
  // Spaltengrößen: summary TEXT (64 KB), description MEDIUMTEXT (16 MB, über dem Formularlimit)
  if (v.summary && Buffer.byteLength(v.summary) > 65535) errors.summary = 'Die Kurzbeschreibung ist zu lang.';

  // Kontakt (öffentlich) und Antwortadresse der Mails zu Buchungen (leer = Kontakt-E-Mail)
  const { isAddress } = require('../../lib/mailer');
  v.contact_email = text(body.contact_email);
  v.contact_phone = text(body.contact_phone);
  v.reply_to_email = text(body.reply_to_email);
  for (const f of ['contact_email', 'reply_to_email'])
    if (v[f] && (!isAddress(v[f]) || v[f].length > 255)) errors[f] = 'Bitte eine einzelne gültige E-Mail-Adresse angeben.';
  if (v.contact_phone && v.contact_phone.length > 50) errors.contact_phone = 'Höchstens 50 Zeichen.';

  const num = (field, opts, target, factor = 1) => {
    const r = int(body[field], opts);
    if (r.error) errors[field] = r.error;
    v[target] = r.value == null ? null : r.value * factor;
  };
  num('default_days', { min: 1, max: 365 }, 'default_days');
  // Übliche Uhrzeiten je Tag: füllen die Tage eines neuen Termins vor
  for (const f of ['default_start_time', 'default_end_time']) {
    const raw = text(body[f]);
    v[f] = raw ? parseTime(raw) : null;
    if (raw && !v[f]) errors[f] = 'Bitte eine Uhrzeit wie 09:00 eingeben.';
  }
  if (v.default_start_time && v.default_end_time && v.default_end_time === v.default_start_time && !errors.default_end_time)
    errors.default_end_time = 'Beginn und Ende sind gleich. Eine frühere Endzeit heißt: endet am Folgetag.';
  if (v.default_end_time && !v.default_start_time && !errors.default_start_time)
    errors.default_start_time = 'Bitte auch den Beginn angeben.';
  num('default_capacity', { min: 1, max: 1000000 }, 'default_capacity');
  num('default_registration_opens_before_days', { min: 0, max: 3650 }, 'default_registration_opens_before_minutes', MIN_PER_DAY);
  num('default_registration_closes_before_days', { min: 0, max: 3650 }, 'default_registration_closes_before_minutes', MIN_PER_DAY);
  v.default_waitlist_enabled = body.default_waitlist_enabled === '1' ? 1 : 0;

  const o = v.default_registration_opens_before_minutes;
  const c = v.default_registration_closes_before_minutes;
  if (o != null && c != null && o <= c && !errors.default_registration_opens_before_days)
    errors.default_registration_opens_before_days = 'Die Anmeldung muss öffnen, bevor sie schließt.';

  return { values: v, errors };
}

/** Datensatz → Formularwerte (Minuten → Tage). */
function toForm(e) {
  const days = (m) => (m == null ? '' : String(m / MIN_PER_DAY));
  return {
    title: e.title,
    slug: e.slug,
    summary: e.summary || '',
    description: e.description || '',
    contact_email: e.contact_email || '',
    contact_phone: e.contact_phone || '',
    reply_to_email: e.reply_to_email || '',
    default_days: e.default_days == null ? '' : String(e.default_days),
    default_start_time: parseTime(e.default_start_time) || '',
    default_end_time: parseTime(e.default_end_time) || '',
    default_capacity: e.default_capacity == null ? '' : String(e.default_capacity),
    default_waitlist_enabled: e.default_waitlist_enabled ? '1' : '',
    default_registration_opens_before_days: days(e.default_registration_opens_before_minutes),
    default_registration_closes_before_days: days(e.default_registration_closes_before_minutes),
  };
}

async function uniqueSlug(base, exceptId) {
  const root = base || 'veranstaltung';
  if (!(await repo.slugExists(root, exceptId))) return root;
  for (let i = 2; ; i++) {
    const candidate = `${root}-${i}`;
    if (!(await repo.slugExists(candidate, exceptId))) return candidate;
  }
}

async function getOr404(id) {
  const e = await repo.findById(id);
  if (!e) throw new HttpError(404, 'Veranstaltung nicht gefunden');
  return e;
}

/** Kernfelder und Felder der Erweiterungen lesen; alle Fehler gemeinsam melden. */
async function readAll(body, event) {
  const core = readEventInput(body);
  const ext = await extensions.read(body, { event, entity: event });
  const t = tr.read(body);
  return { values: core.values, extValues: ext.values, trValues: t.values, errors: { ...core.errors, ...ext.errors, ...t.errors } };
}

async function create(body, user) {
  const { values, extValues, trValues, errors } = await readAll(body, null);
  if (values.slug && !errors.slug && (await repo.slugExists(values.slug)))
    errors.slug = 'Diese Adresse ist schon vergeben.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (!values.slug) values.slug = await uniqueSlug(slugify(values.title));
  const id = crypto.randomUUID();
  await withTransaction(async (conn) => {
    await repo.insert(id, values, user.id, conn);
    await extensions.save(conn, id, extValues);
    await tr.save(conn, id, trValues, user.id);
  });
  return id;
}

async function update(id, body, user) {
  const event = await getOr404(id);
  const { values, extValues, trValues, errors } = await readAll(body, event);
  if (values.slug && values.slug !== event.slug && !errors.slug && (await repo.slugExists(values.slug, id)))
    errors.slug = 'Diese Adresse ist schon vergeben.';
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (!values.slug) values.slug = event.slug; // Adresse nicht stillschweigend ändern
  await withTransaction(async (conn) => {
    await repo.update(id, values, user.id, conn);
    await extensions.save(conn, id, extValues);
    await tr.save(conn, id, trValues, user.id);
    await repo.touch(id, user.id, conn); // auch wenn sich nur Erweiterungsfelder geändert haben
  });
}

async function changeStatus(id, status, user) {
  await getOr404(id);
  if (!STATUSES.includes(status)) throw new ValidationError({ status: 'Unbekannter Status.' });
  if (status === 'published') {
    const reasons = [];
    const missing = (await listImages(id)).filter((img) => !img.alt_text.value).length;
    if (missing)
      reasons.push(`${missing === 1 ? 'Ein Bild hat' : `${missing} Bilder haben`} keinen Alternativtext. Bitte ergänzen Sie ihn an der Datei oder in der Veranstaltung.`);
    reasons.push(...(await extensions.publishErrors(id)));
    if (reasons.length) throw new ValidationError({ status: `Noch nicht veröffentlichbar: ${reasons.join(' ')}` });
  }
  await repo.setStatus(id, status, user.id);
}

/**
 * Kopie als Entwurf: Texte samt Übersetzungen, Vorgaben, Bilder (Verweis auf dieselben Dateien) und alles,
 * was Erweiterungen mitkopieren (Kategorien, Inhaltsfelder, Preise, Buchungsart, Voraussetzungen).
 * Ohne Termine, Buchungen und Anfragen. Der Titel bekommt „(Kopie)“, die Adresse wird neu gebildet.
 */
async function duplicate(id, user) {
  const e = await getOr404(id);
  const values = Object.fromEntries(repo.FIELDS.map((f) => [f, e[f]]));
  values.title = `${e.title} (Kopie)`.slice(0, 255);
  values.slug = await uniqueSlug(slugify(values.title));
  const newId = crypto.randomUUID();
  await withTransaction(async (conn) => {
    await repo.insert(newId, values, user.id, conn); // Status: Entwurf (Vorgabe der Tabelle)
    await tr.copy(conn, id, newId);
    await conn.query(
      `INSERT INTO event_images (id, event_id, file_id, role, sort_order, title, alt_text, caption)
       SELECT UUID(), ?, file_id, role, sort_order, title, alt_text, caption FROM event_images WHERE event_id = ?`,
      [newId, id]);
    await extensions.copy(conn, id, newId);
  });
  return newId;
}

/* ---------- Bilder ---------- */

/** Wirksamer Wert: eigener Wert der Verknüpfung, sonst Wert der Datei (live geerbt). */
function effective(own, fromFile) {
  if (own != null) return { value: own, source: 'override' };
  if (fromFile != null) return { value: fromFile, source: 'file' };
  return { value: null, source: null };
}

function mapImage(r) {
  return {
    id: r.id,
    role: r.role,
    sort_order: r.sort_order,
    url: `/files/${r.file_id}`,
    file: {
      id: r.file_id,
      original_name: r.original_name,
      mime_type: r.mime_type,
      size_bytes: Number(r.size_bytes),
      width: r.width,
      height: r.height,
      title: r.file_title,
      copyright: r.copyright,
      alt_text: r.file_alt_text,
      caption: r.file_caption,
    },
    override: { title: r.title, alt_text: r.alt_text, caption: r.caption },
    title: effective(r.title, r.file_title),
    alt_text: effective(r.alt_text, r.file_alt_text),
    caption: effective(r.caption, r.file_caption),
    copyright: r.copyright, // nur an der Datei
  };
}

async function listImages(eventId) {
  return (await images.listForEvent(eventId)).map(mapImage);
}

async function coversFor(eventIds) {
  const rows = await images.listCovers(eventIds);
  return Object.fromEntries(rows.map((r) => [r.event_id, mapImage(r)]));
}

function readRole(value) {
  const role = text(value) || 'gallery';
  if (!ROLES.includes(role)) throw new ValidationError({ role: 'Unbekannte Rolle.' });
  return role;
}

const ALT_REQUIRED = 'Die Veranstaltung ist veröffentlicht. Bitte einen Alternativtext angeben, sonst müsste sie zurück auf Entwurf.';

async function addImage(eventId, upload, body, user) {
  const event = await getOr404(eventId);
  if (!upload) throw new ValidationError({ upload: 'Bitte eine Bilddatei auswählen.' });
  const role = readRole(body.role);
  const meta = files.readMeta(body);
  if (event.status === 'published' && !meta.alt_text) throw new ValidationError({ image: ALT_REQUIRED });
  // Angaben beim Hochladen gehören zur Datei und gelten damit überall
  const fileId = await files.createImage(upload, user.id, meta);
  try {
    await withTransaction(async (conn) => {
      if (role === 'cover') await images.demoteCover(conn, eventId);
      await images.insert(conn, {
        id: crypto.randomUUID(),
        event_id: eventId,
        file_id: fileId,
        role,
        sort_order: await images.nextSortOrder(conn, eventId),
        title: null,
        alt_text: null,
        caption: null,
      });
      await repo.touch(eventId, user.id, conn);
    });
  } catch (err) {
    await files.deleteIfUnreferenced(fileId);
    throw err;
  }
}

async function updateImage(eventId, imageId, body, user) {
  const event = await getOr404(eventId);
  const img = await images.findForEvent(eventId, imageId);
  if (!img) throw new HttpError(404, 'Bild nicht gefunden');
  const role = readRole(body.role);
  // leer = Wert der Datei übernehmen
  const own = files.readMeta(body, ['title', 'alt_text', 'caption']);
  if (event.status === 'published' && !own.alt_text && !img.file_alt_text) throw new ValidationError({ image: ALT_REQUIRED });
  const sort = int(body.sort_order, { min: 0, max: 100000 });
  if (sort.error) throw new ValidationError({ sort_order: sort.error });
  await withTransaction(async (conn) => {
    if (role === 'cover') await images.demoteCover(conn, eventId, imageId);
    await images.update(conn, imageId, {
      role,
      sort_order: sort.value == null ? img.sort_order : sort.value,
      title: own.title,
      alt_text: own.alt_text,
      caption: own.caption,
    });
    await repo.touch(eventId, user.id, conn);
  });
}

async function removeImage(eventId, imageId, user) {
  const img = await images.findForEvent(eventId, imageId);
  if (!img) throw new HttpError(404, 'Bild nicht gefunden');
  await images.remove(imageId);
  await files.deleteIfUnreferenced(img.file_id);
  await repo.touch(eventId, user.id);
}

/** Ändert die Angaben an der Datei. Nur für Dateien, die diese Veranstaltung verwendet. */
async function updateFileMeta(eventId, fileId, body, user) {
  if (!(await images.eventUsesFile(eventId, fileId))) throw new HttpError(404, 'Datei nicht gefunden');
  const meta = files.readMeta(body);
  if (!meta.alt_text) {
    // Veröffentlichte Veranstaltungen, die den Alternativtext dieser Datei erben, würden ihn verlieren
    const affected = await images.publishedEventsInheritingAlt(fileId);
    if (affected.length)
      throw new ValidationError({
        image: `Der Alternativtext der Datei wird von veröffentlichten Veranstaltungen verwendet: ${affected.join(', ')}. Bitte dort einen eigenen Alternativtext setzen oder hier einen angeben.`,
      });
  }
  await files.updateMeta(fileId, meta);
  await repo.touch(eventId, user.id);
}

/* ---------- Ausgabe ---------- */

/**
 * ext: Ausgabe der Erweiterungen für diese Veranstaltung, z. B. { fields: [...] }
 * lang/trRow: Sprache der Anfrage und Übersetzung dazu (fehlende Felder auf Deutsch, in fallback genannt)
 */
function toApi(e, imgs, ext = {}, { lang = i18n.MAIN, trRow = null } = {}) {
  const { values: v, fallback } = tr.apply(e, trRow);
  return {
    id: e.id,
    slug: e.slug,
    lang,
    fallback: lang === i18n.MAIN ? [] : fallback, // Felder, die mangels Übersetzung auf Deutsch kommen
    title: v.title,
    summary: v.summary, // HTML (bereinigt)
    summary_text: toPlainText(v.summary),
    description: v.description, // HTML (bereinigt)
    status: e.status,
    // Kontakt für Fragen; null ohne Angabe
    contact: e.contact_email || e.contact_phone ? { email: e.contact_email || null, phone: e.contact_phone || null } : null,
    // Dauer für Kund:innen aus „Anzahl Tage“ (z. B. für Anfragen ohne Termin); null ohne Angabe
    duration: e.default_days ? { days: e.default_days, text: i18n.t(lang, e.default_days === 1 ? 'events.duration_one' : 'events.duration', { n: e.default_days }) } : null,
    defaults: {
      days: e.default_days,
      start_time: parseTime(e.default_start_time),
      end_time: parseTime(e.default_end_time),
      capacity: e.default_capacity,
      waitlist_enabled: !!e.default_waitlist_enabled,
      registration_opens_before_minutes: e.default_registration_opens_before_minutes,
      registration_closes_before_minutes: e.default_registration_closes_before_minutes,
    },
    images: imgs.map((i) => ({
      id: i.id,
      role: i.role,
      url: i.url,
      width: i.file.width,
      height: i.file.height,
      title: i.title,
      alt_text: i.alt_text,
      caption: i.caption,
      copyright: i.copyright,
    })),
    ...ext,
    updated_at: e.updated_at,
  };
}

module.exports = {
  duplicate,
  STATUSES,
  extensions,
  tr,
  readEventInput,
  toForm,
  getOr404,
  create,
  update,
  changeStatus,
  listImages,
  coversFor,
  addImage,
  updateImage,
  removeImage,
  updateFileMeta,
  toApi,
};
