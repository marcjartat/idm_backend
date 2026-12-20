const crypto = require('crypto');
const repo = require('./requirements.repository');
const files = require('../files');
const time = require('../../lib/time');
const { withTransaction } = require('../../db/pool');
const { text, int, slugify, lengthErrors, SLUG_RE } = require('../../lib/input');
const { richText } = require('../../lib/richtext');
const { HttpError, ValidationError } = require('../../lib/errors');
const events = require('../../lib/events');
const i18n = require('../../lib/i18n');
const db = require('../../db/pool');
const translations = require('../../lib/translations');

const tr = translations.create({
  table: 'requirement_translations', idColumn: 'requirement_id',
  fields: { label: { max: 200 }, description: { max: 1000 }, value_label: { max: 100 } },
});
// Hinweistext je Veranstaltung („Weitere Hinweise“)
const trNote = translations.create({
  table: 'event_requirement_note_translations', idColumn: 'event_id', fields: { note: { richtext: true, maxBytes: 65535 } },
});
const NOTE_SEP = '__'; // Formularfeld der Übersetzung: rq_note__<sprache>

/** Bezeichnung, Erläuterung und Bezeichnung der Angabe in einer Sprache (Deutsch, wo nichts übersetzt ist) */
function localize(item, t) {
  if (!t) return item;
  const a = tr.apply({ label: item.label, description: item.description, value_label: item.value_label }, t);
  return { ...item, ...a.values };
}

const TIMINGS = { booking: 'beim Buchen verpflichtend', later: 'kann nachgereicht werden' };
const PROOF_STATUSES = { open: 'offen', submitted: 'eingereicht', approved: 'geprüft', rejected: 'abgelehnt' };

/* ---------- Liste der Voraussetzungen ---------- */

async function readInput(body, existing) {
  const errors = {};
  const v = {};
  v.label = text(body.label);
  if (!v.label) errors.label = 'Bitte eine Bezeichnung angeben.';
  v.slug = text(body.slug) || slugify(v.label || '');
  if (v.slug && !SLUG_RE.test(v.slug)) errors.slug = 'Nur Kleinbuchstaben, Ziffern und Bindestriche.';
  else if (v.slug && (await repo.slugExists(v.slug, existing && existing.id))) errors.slug = 'Dieses Kürzel ist schon vergeben.';
  v.description = text(body.description);
  v.ask_confirm = body.ask_confirm === '1' ? 1 : 0;
  v.ask_value = body.ask_value === '1' ? 1 : 0;
  v.value_label = v.ask_value ? text(body.value_label) : null;
  v.ask_file = body.ask_file === '1' ? 1 : 0;
  if (!v.ask_confirm && !v.ask_value && !v.ask_file) errors.ask = 'Bitte mindestens eine Abfrage wählen (Bestätigung, Angabe oder Datei).';
  const so = int(body.sort_order, { min: 0, max: 1000000 });
  if (so.error) errors.sort_order = so.error;
  v.sort_order = so.value != null ? so.value : existing ? existing.sort_order : await repo.nextSortOrder();
  v.is_active = existing ? (body.is_active === '1' ? 1 : 0) : 1;
  Object.assign(errors, lengthErrors(v, { label: 200, slug: 100, description: 1000, value_label: 100 }));
  const t = tr.read(body);
  Object.assign(errors, t.errors);
  return { values: v, errors, trValues: t.values };
}

const toForm = (r) => ({
  label: r.label, slug: r.slug, description: r.description || '', ask_confirm: r.ask_confirm ? '1' : '', ask_value: r.ask_value ? '1' : '',
  value_label: r.value_label || '', ask_file: r.ask_file ? '1' : '', sort_order: String(r.sort_order), is_active: r.is_active ? '1' : '',
});

async function getOr404(id) {
  const r = await repo.findById(id);
  if (!r) throw new HttpError(404, 'Voraussetzung nicht gefunden');
  return r;
}

async function create(body, user) {
  const { values, errors, trValues } = await readInput(body, null);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const id = crypto.randomUUID();
  await repo.insert(id, values, user.id);
  await tr.save(db, id, trValues, user.id);
  return id;
}

async function update(id, body, user) {
  const existing = await getOr404(id);
  const { values, errors, trValues } = await readInput(body, existing);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  await repo.update(id, values, user.id);
  await tr.save(db, id, trValues, user.id);
}

async function remove(id) {
  await getOr404(id);
  const u = await repo.usage(id);
  if (u.events || u.proofs)
    throw new ValidationError({ delete: `Wird verwendet (${u.events} Veranstaltung(en), ${u.proofs} Nachweis(e)). Bitte deaktivieren statt löschen.` });
  await repo.remove(id);
}

/** Was abgefragt wird, als Text: „Bestätigung, Nummer, Datei“ */
const asksText = (r) => [r.ask_confirm && 'Bestätigung', r.ask_value && (r.value_label || 'Angabe'), r.ask_file && 'Nachweis als Datei'].filter(Boolean).join(', ');

/** Frist eines Nachweises aus dem ersten Tag des Termins */
const dueDate = (item, firstDate) => (item.timing === 'later' && firstDate
  ? time.addDays(firstDate, -(item.due_days_before || 0)) : null);

/* ---------- Abschnitt im Formular der Veranstaltung ---------- */

async function eventForm(entity, body) {
  const catalog = await repo.list();
  const current = entity && entity.id ? (await repo.forEvents([entity.id]))[entity.id] || [] : [];
  const note = entity && entity.id ? (await repo.notesFor([entity.id]))[entity.id] || '' : '';
  const byId = new Map(current.map((c) => [c.requirement_id, c]));
  const rows = catalog.filter((r) => r.is_active || byId.has(r.id)).map((r) => {
    const c = byId.get(r.id);
    return {
      id: r.id, label: r.label + (r.is_active ? '' : ' (deaktiviert)'), asks: asksText(r),
      on: body ? body[`rq_${r.id}`] === '1' : !!c,
      timing: body ? body[`rq_${r.id}_timing`] || 'booking' : c ? c.timing : 'booking',
      days: body ? body[`rq_${r.id}_days`] || '' : c && c.due_days_before != null ? String(c.due_days_before) : '',
    };
  });
  const stored = entity && entity.id ? await trNote.of(entity.id) : {};
  const noteTr = i18n.others().map((lang) => {
    const name = 'rq_note' + NOTE_SEP + lang;
    return { lang, name, value: body ? richText(body[name]) || '' : (stored[lang] && stored[lang].note) || '' };
  });
  return { rows, note: body ? richText(body.rq_note) || '' : note, noteTr, timings: TIMINGS };
}

async function readEvent(body) {
  if (body.rq_present !== '1') return { values: undefined, errors: {} };
  const errors = {};
  const catalog = await repo.list();
  const items = [];
  for (const r of catalog) {
    if (body[`rq_${r.id}`] !== '1') continue;
    const timing = TIMINGS[body[`rq_${r.id}_timing`]] ? body[`rq_${r.id}_timing`] : 'booking';
    const d = int(body[`rq_${r.id}_days`], { min: 0, max: 3650 });
    if (d.error) errors[`rq_${r.id}`] = `${r.label}: ${d.error}`;
    items.push({ requirement_id: r.id, timing, due_days_before: timing === 'later' ? d.value : null });
  }
  const note = richText(body.rq_note);
  if (note && Buffer.byteLength(note) > 65535) errors.rq_note = 'Der Text ist zu lang.';
  // Übersetzungen nur mit deutschem Text; Formular ohne diese Felder lässt sie unverändert
  let noteTr = null;
  if (i18n.others().some((l) => Object.prototype.hasOwnProperty.call(body, 'rq_note' + NOTE_SEP + l))) {
    noteTr = {};
    for (const l of i18n.others()) {
      const v = note ? richText(body['rq_note' + NOTE_SEP + l]) : null;
      if (v && Buffer.byteLength(v) > 65535) errors['rq_note' + NOTE_SEP + l] = 'Der Text ist zu lang.';
      noteTr[l] = { note: v };
    }
  }
  return { values: { items, note, noteTr }, errors };
}

/** Öffentliche Ausgabe je Veranstaltung: { items, note } oder nichts, wenn leer */
async function eventOutput(ids, { lang = i18n.MAIN } = {}) {
  lang = i18n.pick(lang);
  const all = await repo.forEvents(ids, { activeOnly: true });
  const notes = await repo.notesFor(ids);
  const reqIds = [...new Set(Object.values(all).flat().map((r) => r.requirement_id))];
  const t = await tr.forLang(reqIds, lang);
  const tn = await trNote.forLang(ids, lang);
  for (const id of ids) if (notes[id] && tn[id] && tn[id].note) notes[id] = tn[id].note;
  const out = {};
  for (const id of ids) {
    const items = (all[id] || []).map((x) => localize(x, t[x.requirement_id])).map((r) => ({
      key: r.slug, label: r.label, description: r.description, timing: r.timing, timing_text: i18n.t(lang, `requirements.timing.${r.timing}`),
      due_days_before: r.due_days_before, asks: { confirm: r.ask_confirm, value: r.ask_value, value_label: r.value_label, file: r.ask_file },
    }));
    if (items.length || notes[id]) out[id] = { items, note: notes[id] || null };
  }
  return out;
}

/* ---------- Buchung ---------- */

/** Daten fürs Buchungsformular eines Termins oder null */
async function bookingFormData(occurrence) {
  const items = ((await repo.forEvents([occurrence.event_id], { activeOnly: true }))[occurrence.event_id] || []).map((r, k) => ({
    k, key: r.slug, requirement_id: r.requirement_id, label: r.label, description: r.description, timing: r.timing,
    due_date: dueDate(r, occurrence.first_date),
    ask_confirm: r.ask_confirm, ask_value: r.ask_value, value_label: r.value_label || 'Angabe', ask_file: r.ask_file,
  }));
  if (!items.length) return null;
  const t = await tr.allFor(items.map((it) => it.requirement_id));
  for (const it of items) it.translations = t[it.requirement_id] || {};
  return { items };
}

/** Eingaben eines Nachweises (Formularfelder mit Präfix) lesen. → { confirmed, value, upload, error } */
function readProofFields(body, filesIn, prefix, item, { required, lang = i18n.MAIN }) {
  const T = (key, vars) => i18n.t(lang, key, vars);
  const valueLabel = item.value_label || T('requirements.value_label_default');
  const confirmed = item.ask_confirm && body[`${prefix}_ok`] === '1';
  const value = item.ask_value ? text(body[`${prefix}_value`]) : null;
  const upload = item.ask_file ? (filesIn || []).find((f) => f.fieldname === `${prefix}_file` && f.size > 0) || null : null;
  const missing = [];
  if (item.ask_confirm && !confirmed) missing.push(T('rq.err.confirm'));
  if (item.ask_value && !value) missing.push(T('rq.err.value', { label: valueLabel }));
  if (item.ask_file && !upload) missing.push(T('rq.err.file'));
  let error = null;
  if (value && value.length > 255) error = T('rq.err.value_long', { label: item.label });
  else if (upload && !files.detectDocumentType(upload.buffer)) error = T('rq.err.file_type', { label: item.label });
  else if (required && missing.length) error = T('rq.err.missing', { label: item.label, list: missing.join(', ') });
  return { confirmed, value, upload, complete: !missing.length, error };
}

/** Formular der Buchung lesen: je Person und Voraussetzung */
async function bookingRead(body, { data, participants, files: filesIn, lang = i18n.MAIN }) {
  const errors = {};
  const values = participants.map((p) => {
    const errs = [];
    const proofs = data.items.map((item) => {
      const shown = localize(item, (item.translations || {})[lang]);
      const r = readProofFields(body, filesIn, `p${p.index}_rq${item.k}`, shown, { required: item.timing === 'booking', lang });
      if (r.error) errs.push(r.error);
      return { item, ...r };
    });
    if (errs.length) errors[`p${p.index}`] = errs.join(' ');
    return proofs;
  });
  return { values, errors };
}

async function bookingSave(conn, booking, participantIds, values) {
  const rows = [];
  for (let i = 0; i < participantIds.length; i++) {
    for (const pr of values[i] || []) {
      const fileId = pr.upload ? await files.createDocument(pr.upload, null, { conn }) : null;
      const touched = pr.confirmed || pr.value || fileId;
      rows.push({
        id: crypto.randomUUID(), booking_id: booking.id, participant_id: participantIds[i], requirement_id: pr.item.requirement_id,
        label: pr.item.label, timing: pr.item.timing, due_date: pr.item.due_date, confirmed: pr.confirmed ? 1 : 0, value: pr.value,
        file_id: fileId, status: pr.complete ? 'submitted' : 'open', submitted_at: touched ? new Date() : null,
      });
    }
  }
  await repo.insertProofs(conn, rows);
}

/** Nachweise einer Buchung je Person: [{ participant, proofs }] oder null */
/** lang: Bezeichnungen übersetzt (Seite der Buchenden); ohne lang wie gespeichert */
async function byParticipant(booking, participants, lang = null) {
  const proofs = await repo.proofsForBooking(booking.id);
  if (!proofs.length) return null;
  if (lang && lang !== i18n.MAIN) {
    const t = await tr.forLang([...new Set(proofs.map((p) => p.requirement_id))], lang);
    for (const p of proofs) Object.assign(p, localize({ label: p.label, value_label: p.value_label }, t[p.requirement_id]));
  }
  return participants
    .map((p) => ({ participant: p, proofs: proofs.filter((x) => x.participant_id === p.id) }))
    .filter((g) => g.proofs.length);
}

/* ---------- API ---------- */

/** GET …/bookings/options: was je Person abgefragt wird */
function apiOptions(data, lang = i18n.MAIN) {
  return data.items.map((x) => localize(x, (x.translations || {})[lang])).map((it) => ({
    key: it.key, label: it.label, description: it.description || null,
    timing: it.timing, timing_text: i18n.t(lang, `requirements.timing.${it.timing}`), due_date: it.due_date,
    asks: { confirm: !!it.ask_confirm, value: !!it.ask_value, value_label: it.ask_value ? it.value_label : null, file: !!it.ask_file },
  }));
}

/**
 * JSON der Buchung in Formularfelder: je Person requirements: { <key>: { confirmed, value } },
 * Dateien im Feld file.<person>.<key> (person: self oder Index in participants)
 */
function fromJson(json, body, filesIn, data) {
  const byKey = new Map(data.items.map((it) => [it.key, it]));
  const put = (index, reqs) => {
    if (!reqs || typeof reqs !== 'object' || Array.isArray(reqs)) return;
    for (const [key, v] of Object.entries(reqs)) {
      const it = byKey.get(key);
      if (!it || !v || typeof v !== 'object') continue;
      const prefix = `p${index}_rq${it.k}`;
      if (v.confirmed === true) body[`${prefix}_ok`] = '1';
      if (v.value != null && typeof v.value !== 'object') body[`${prefix}_value`] = String(v.value);
    }
  };
  const booker = json.booker && typeof json.booker === 'object' ? json.booker : {};
  put('self', booker.requirements);
  (Array.isArray(json.participants) ? json.participants : []).forEach((p, i) => put(i, p && p.requirements));
  for (const f of filesIn) {
    const m = /^file\.(self|\d+)\.(.+)$/.exec(f.fieldname || '');
    const it = m && byKey.get(m[2]);
    if (it) f.fieldname = `p${m[1]}_rq${it.k}_file`;
  }
}

/** Ein Nachweis als JSON (ohne interne Angaben wie Prüfer:in) */
const proofApi = (y, lang = i18n.MAIN, t = null) => { const x = localize(y, t); return {
  id: x.id, participant_id: x.participant_id, label: x.label, description: x.description || null,
  timing: x.timing, due_date: x.due_date, status: x.status, status_text: i18n.t(lang, `requirements.proof_status.${x.status}`),
  asks: { confirm: x.ask_confirm, value: x.ask_value, value_label: x.ask_value ? x.value_label || i18n.t(lang, 'requirements.value_label_default') : null, file: x.ask_file },
  confirmed: x.confirmed, value: x.value, file: x.file_id ? { name: x.file_name, size: x.file_size } : null,
  review_note: x.status === 'rejected' ? x.review_note : null, submitted_at: x.submitted_at,
  can_submit: x.status !== 'approved',
}; };

/** Nachweis als JSON in einer Sprache (lädt die Übersetzung der Voraussetzung) */
async function proofApiIn(x, lang) {
  const t = await tr.forLang([x.requirement_id], i18n.pick(lang));
  return proofApi(x, lang, t[x.requirement_id]);
}

/** GET /api/bookings/:token: Nachweise je Person */
async function apiData(booking, participants, lang) {
  const proofs = await repo.proofsForBooking(booking.id);
  if (!proofs.length) return null;
  const t = await tr.forLang([...new Set(proofs.map((p) => p.requirement_id))], i18n.pick(lang));
  return proofs.map((p) => proofApi(p, lang, t[p.requirement_id]));
}

/** Nachweis nachreichen (Seite der Buchenden). booking: über den geheimen Link geladen */
async function submitProof(booking, proofId, body, filesIn, lang = booking.lang) {
  lang = i18n.pick(lang);
  const proof = await repo.findProof(proofId);
  if (!proof || proof.booking_id !== booking.id) throw new HttpError(404, 'Nachweis nicht gefunden');
  if (['declined', 'cancelled'].includes(booking.status)) throw new ValidationError({ [`proof_${proofId}`]: i18n.t(lang, 'rq.err.ended') });
  if (proof.status === 'approved') throw new ValidationError({ [`proof_${proofId}`]: i18n.t(lang, 'rq.err.approved') });
  const t = (await tr.forLang([proof.requirement_id], lang))[proof.requirement_id];
  const item = localize({ ...proof }, t);
  const r = readProofFields(body, filesIn, 'proof', item, { required: true, lang });
  if (r.error) throw new ValidationError({ [`proof_${proofId}`]: r.error });
  await withTransaction(async (conn) => {
    const fileId = r.upload ? await files.createDocument(r.upload, null, { conn }) : proof.file_id;
    await repo.updateProof(conn, proofId, {
      confirmed: r.confirmed ? 1 : 0, value: r.value, file_id: fileId, status: 'submitted', submitted_at: new Date(),
      review_note: null, reviewed_at: null, reviewed_by_user_id: null, entered_by_user_id: null,
    });
  });
}

/**
 * Von der Redaktion erfasst (z. B. Kälteschein hochgeladen): gilt sofort als geprüft.
 * Nicht Angegebenes bleibt wie bisher (Datei, Angabe); mindestens eine Datei, Angabe oder Bestätigung muss danach vorliegen.
 */
async function enterProof(proofId, body, filesIn, user) {
  const proof = await repo.findProof(proofId);
  if (!proof) throw new HttpError(404, 'Nachweis nicht gefunden');
  const r = readProofFields(body, filesIn, 'proof', proof, { required: false });
  if (r.error) throw new ValidationError({ [`proof_${proofId}`]: r.error });
  const value = proof.ask_value ? (r.value || proof.value || null) : null;
  const confirmed = proof.ask_confirm ? (r.confirmed || proof.confirmed) : false;
  if (!r.upload && !proof.file_id && !value && !confirmed) {
    throw new ValidationError({ [`proof_${proofId}`]: 'Bitte eine Datei hochladen, eine Angabe eintragen oder bestätigen.' });
  }
  await withTransaction(async (conn) => {
    const fileId = r.upload ? await files.createDocument(r.upload, null, { conn }) : proof.file_id;
    const now = new Date();
    await repo.updateProof(conn, proofId, {
      confirmed: confirmed ? 1 : 0, value, file_id: fileId, status: 'approved', submitted_at: now,
      review_note: null, reviewed_at: now, reviewed_by_user_id: user.id, entered_by_user_id: user.id,
    });
  });
  return proof;
}

/** Prüfen in der Verwaltung: approve | reject | reopen */
/** opts: { notify: bei Ablehnung die buchende Person benachrichtigen (Vorgabe ja) } */
async function review(proofId, action, note, user, { notify = true } = {}) {
  const proof = await repo.findProof(proofId);
  if (!proof) throw new HttpError(404, 'Nachweis nicht gefunden');
  const status = { approve: 'approved', reject: 'rejected', reopen: 'open' }[action];
  if (!status) throw new ValidationError({ review: 'Unbekannte Aktion.' });
  const n = text(note);
  if (status === 'rejected' && !n) throw new ValidationError({ review: 'Bitte beim Ablehnen einen Grund angeben; die Person sieht ihn.' });
  if (n && n.length > 500) throw new ValidationError({ review: 'Begründung: höchstens 500 Zeichen.' });
  await withTransaction((conn) => repo.updateProof(conn, proofId, {
    status, review_note: status === 'approved' ? null : n, reviewed_at: status === 'open' ? null : new Date(), reviewed_by_user_id: status === 'open' ? null : user.id,
  }));
  if (status === 'rejected') await events.emit('proof.rejected', { id: proofId, bookingId: proof.booking_id, notify, userId: user.id });
  return proof;
}

module.exports = {
  TIMINGS, PROOF_STATUSES, readInput, toForm, getOr404, create, update, remove, asksText,
  eventForm, readEvent, eventOutput, bookingFormData, bookingRead, bookingSave, byParticipant, submitProof, enterProof, review,
  apiOptions, fromJson, apiData, proofApi, proofApiIn, tr, trNote,
};
