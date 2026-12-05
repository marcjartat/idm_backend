const crypto = require('crypto');
const repo = require('./speakers.repository');
const time = require('../../lib/time');
const { text, lengthErrors } = require('../../lib/input');
const { richText, toPlainText } = require('../../lib/richtext');
const { HttpError, ValidationError } = require('../../lib/errors');

const asList = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]).map(String).filter(Boolean);
const unique = (list) => [...new Set(list)];

/* ---------- Referent:innen ---------- */

function readInput(body, existing) {
  const errors = {};
  const v = {};
  v.name = text(body.name);
  if (!v.name) errors.name = 'Bitte einen Namen angeben.';
  v.title = text(body.title);
  v.organization = text(body.organization);
  v.bio = richText(body.bio);
  if (v.bio && Buffer.byteLength(v.bio) > 65535) errors.bio = 'Der Text ist zu lang.';
  v.email = text(body.email);
  if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) errors.email = 'Bitte eine gültige E-Mail-Adresse angeben.';
  v.phone = text(body.phone);
  Object.assign(errors, lengthErrors(v, { name: 200, title: 200, organization: 200, email: 255, phone: 50 }));
  v.is_active = existing ? (body.is_active === '1' ? 1 : 0) : 1;
  return { values: v, errors };
}

function toForm(s) {
  const x = (v) => (v == null ? '' : String(v));
  return {
    name: s.name, title: x(s.title), organization: x(s.organization), bio: x(s.bio),
    email: x(s.email), phone: x(s.phone), is_active: s.is_active ? '1' : '',
  };
}

async function getOr404(id) {
  const s = await repo.find(id);
  if (!s) throw new HttpError(404, 'Referent:in nicht gefunden');
  return s;
}

async function create(body, user) {
  const { values, errors } = readInput(body, null);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const id = crypto.randomUUID();
  await repo.insert(id, values, user.id);
  return id;
}

async function update(id, body, user) {
  const existing = await getOr404(id);
  const { values, errors } = readInput(body, existing);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  await repo.update(id, values, user.id);
}

async function remove(id) {
  const s = await getOr404(id);
  if (s.usage_count)
    throw new ValidationError({ delete: `Ist ${s.usage_count} Termin(en) zugeordnet. Deaktivieren Sie den Eintrag stattdessen.` });
  await repo.remove(id);
}

/** Öffentliche Angaben (ohne E-Mail und Telefon) */
const publicOf = (s) => ({
  id: s.id, name: s.name, title: s.title, organization: s.organization, bio: s.bio, bio_text: toPlainText(s.bio),
});

/* ---------- Erweiterung der Termine ---------- */

/**
 * Formular: Mehrfachauswahl „sp_occ“ für den Termin, je gespeichertem Tag „sp_s_<id>_own“ und „sp_s_<id>“.
 * Marker „speakers_present“: ohne ihn bleiben die Zuordnungen unverändert.
 * Abweichungen je Tag gibt es erst nach dem ersten Speichern (Tage brauchen eine ID).
 */
function makeOccurrenceExtension(isEnabled) {
  async function assigned(occurrenceId) {
    if (!occurrenceId) return { occurrence: [], sessions: {} };
    const occ = (await repo.forOccurrences([occurrenceId])).map((r) => r.speaker_id);
    const sessions = {};
    for (const r of await repo.forSessionsOf([occurrenceId])) (sessions[r.session_id] ||= []).push(r.speaker_id);
    return { occurrence: occ, sessions };
  }

  return {
    name: 'speakers',
    isEnabled,
    formView: 'speakers/_occurrence_form',
    publicView: 'speakers/_public',

    async form(entity, body) {
      const current = await assigned(entity && entity.id);
      const sessions = (entity && entity.sessions) || [];
      const occ = body ? asList(body.sp_occ) : current.occurrence;
      const used = new Set([...current.occurrence, ...Object.values(current.sessions).flat()]);
      const options = (await repo.list())
        .filter((s) => s.is_active || used.has(s.id))
        .map((s) => ({ value: s.id, label: s.name + (s.organization ? ` (${s.organization})` : '') + (s.is_active ? '' : ' – deaktiviert') }));
      return {
        options,
        occurrence: occ,
        isNew: !(entity && entity.id),
        sessions: sessions.map((s) => {
          const own = body ? body[`sp_s_${s.id}_own`] === '1' : !!current.sessions[s.id];
          return {
            id: s.id,
            label: `${time.formatDate(s.session_date, { weekday: true })}, ${time.formatSessionTime(s)}`,
            own,
            ids: body ? asList(body[`sp_s_${s.id}`]) : current.sessions[s.id] || [],
          };
        }),
      };
    },

    async read(body, { entity }) {
      if (body.speakers_present !== '1') return { values: null, errors: {} };
      const current = await assigned(entity && entity.id);
      const used = new Set([...current.occurrence, ...Object.values(current.sessions).flat()]);
      const all = await repo.list();
      const ok = (id) => all.some((s) => s.id === id && (s.is_active || used.has(id)));
      const errors = {};
      const occurrence = unique(asList(body.sp_occ));
      if (!occurrence.every(ok)) errors.sp_occ = 'Eine Auswahl ist nicht (mehr) verfügbar.';
      const sessions = {};
      for (const s of (entity && entity.sessions) || []) {
        if (body[`sp_s_${s.id}_own`] !== '1') continue;
        const ids = unique(asList(body[`sp_s_${s.id}`]));
        if (!ids.length) errors[`sp_s_${s.id}`] = 'Bitte mindestens eine Person wählen oder „abweichend“ abwählen.';
        else if (!ids.every(ok)) errors[`sp_s_${s.id}`] = 'Eine Auswahl ist nicht (mehr) verfügbar.';
        sessions[s.id] = ids;
      }
      return { values: { occurrence, sessions }, errors };
    },

    async save(conn, occurrenceId, values) {
      if (values == null) return;
      await repo.save(conn, occurrenceId, values);
    },

    async copy(conn, fromId, toId) {
      await repo.copy(conn, fromId, toId);
    },

    /**
     * [{ id, name, title, organization, bio, bio_text, session_ids }]: alle Personen des Termins;
     * session_ids sind die Tage, an denen sie dabei sind.
     */
    async output(occurrenceIds) {
      const occRows = await repo.forOccurrences(occurrenceIds);
      const sesRows = await repo.forSessionsOf(occurrenceIds);
      const sessions = await repo.sessionIdsOf(occurrenceIds);
      const people = new Map((await repo.byIds(unique([...occRows, ...sesRows].map((r) => r.speaker_id)))).map((s) => [s.id, s]));
      const out = {};
      for (const oid of occurrenceIds) {
        const occ = occRows.filter((r) => r.occurrence_id === oid).map((r) => r.speaker_id);
        const overrides = {};
        for (const r of sesRows.filter((x) => x.occurrence_id === oid)) (overrides[r.session_id] ||= []).push(r.speaker_id);
        const order = unique([...occ, ...Object.values(overrides).flat()]);
        const sids = sessions.filter((s) => s.occurrence_id === oid).map((s) => s.id);
        out[oid] = order
          .filter((id) => people.has(id))
          .map((id) => ({
            ...publicOf(people.get(id)),
            session_ids: sids.filter((sid) => (overrides[sid] || occ).includes(id)),
          }))
          .filter((p) => p.session_ids.length || !sids.length);
      }
      return out;
    },
  };
}

module.exports = { readInput, toForm, getOr404, create, update, remove, makeOccurrenceExtension };
