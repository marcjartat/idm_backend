// Übersetzungen redaktioneller Inhalte. Jede Entität hat eine eigene Tabelle <entität>_translations
// (id-Spalte, lang, Textfelder) mit echtem Fremdschlüssel. Deutsch steht in der Entität selbst.
//
//   const tr = require('../../lib/translations').create({
//     table: 'event_translations', idColumn: 'event_id',
//     fields: { title: { max: 255 }, summary: { richtext: true }, description: { richtext: true } },
//   });
//
// Im Formular heißen die Felder tr_<sprache>_<feld> (Partial partials/translations bzw. Reiter in der Ansicht).
// Leere Felder = Deutsch wird angezeigt.
const db = require('../db/pool');
const i18n = require('./i18n');
const { text } = require('./input');
const { richText } = require('./richtext');

function create({ table, idColumn, fields }) {
  const names = Object.keys(fields);

  /** { [id]: { [lang]: { feld: Wert } } } für alle Sprachen */
  async function allFor(ids) {
    const out = Object.fromEntries(ids.map((id) => [id, {}]));
    if (!ids.length) return out;
    const [rows] = await db.query(`SELECT ${idColumn} AS id, lang, ${names.join(', ')} FROM ${table} WHERE ${idColumn} IN (?)`, [ids]);
    for (const r of rows) if (out[r.id]) out[r.id][r.lang] = Object.fromEntries(names.map((n) => [n, r[n]]));
    return out;
  }

  /** { [lang]: Werte } eines Eintrags */
  async function of(id) {
    return id ? (await allFor([id]))[id] : {};
  }

  /** { [id]: { feld: Wert } } in einer Sprache (Deutsch: leer) */
  async function forLang(ids, lang) {
    if (lang === i18n.MAIN || !ids.length) return {};
    const [rows] = await db.query(`SELECT ${idColumn} AS id, ${names.join(', ')} FROM ${table} WHERE lang = ? AND ${idColumn} IN (?)`, [lang, ids]);
    return Object.fromEntries(rows.map((r) => [r.id, r]));
  }

  /**
   * Übersetzung über die deutschen Werte legen. → { values: { feld: Wert }, fallback: [Felder auf Deutsch] }
   * Nur Felder, die auf Deutsch einen Wert haben, zählen als fehlend.
   */
  function apply(entity, row) {
    const values = {};
    const fallback = [];
    for (const n of names) {
      const v = row && row[n] != null && row[n] !== '' ? row[n] : null;
      values[n] = v != null ? v : entity[n];
      if (v == null && entity[n] != null && entity[n] !== '') fallback.push(n);
    }
    return { values, fallback };
  }

  /** Formular lesen: { values: { [lang]: { feld: Wert|null } }, errors } (nur aktive Sprachen außer Deutsch) */
  function read(body) {
    const values = {};
    const errors = {};
    if (body.tr_present !== '1') return { values: null, errors };
    for (const lang of i18n.others()) {
      const v = {};
      for (const n of names) {
        const raw = body[`tr_${lang}_${n}`];
        // parse(raw, body): eigener Leser, z. B. für JSON (Auswahlwerte); Ergebnis null = keine Übersetzung
        v[n] = fields[n].parse ? fields[n].parse(raw, body) : fields[n].richtext ? richText(raw) : text(raw);
        if (v[n] && fields[n].max && v[n].length > fields[n].max) errors[`tr_${lang}_${n}`] = `Höchstens ${fields[n].max} Zeichen.`;
        if (v[n] && fields[n].richtext && Buffer.byteLength(v[n]) > (fields[n].maxBytes || 65535)) errors[`tr_${lang}_${n}`] = 'Der Text ist zu lang.';
      }
      values[lang] = v;
    }
    return { values, errors };
  }

  /** In der Transaktion der Entität speichern; Sprachen ohne Werte werden entfernt */
  async function save(conn, id, values, userId) {
    if (!values) return;
    for (const [lang, v] of Object.entries(values)) {
      if (names.every((n) => v[n] == null)) {
        await conn.query(`DELETE FROM ${table} WHERE ${idColumn} = ? AND lang = ?`, [id, lang]);
        continue;
      }
      await conn.query(
        `INSERT INTO ${table} (${idColumn}, lang, ${names.join(', ')}, updated_by_user_id) VALUES (?, ?, ${names.map(() => '?').join(', ')}, ?)
         ON DUPLICATE KEY UPDATE ${names.map((n) => `${n} = VALUES(${n})`).join(', ')}, updated_by_user_id = VALUES(updated_by_user_id)`,
        [id, lang, ...names.map((n) => (fields[n].json && v[n] != null ? JSON.stringify(v[n]) : v[n])), userId || null]);
    }
  }

  async function copy(conn, fromId, toId) {
    await conn.query(`INSERT INTO ${table} (${idColumn}, lang, ${names.join(', ')}) SELECT ?, lang, ${names.join(', ')} FROM ${table} WHERE ${idColumn} = ?`, [toId, fromId]);
  }

  /**
   * Formularwerte: { [lang]: { feld: Wert } } aus gespeicherten Übersetzungen oder (nach Fehlern) aus dem Formular
   */
  function form(stored, body) {
    const out = {};
    for (const lang of i18n.others()) {
      out[lang] = {};
      for (const n of names) {
        const v = body ? body[`tr_${lang}_${n}`] : stored && stored[lang] ? stored[lang][n] : null;
        // JSON-Felder bleiben als Objekt; die Ansicht stellt sie dar
        out[lang][n] = v == null ? '' : fields[n].json && !body ? v : fields[n].richtext && body ? richText(v) || '' : String(v);
      }
    }
    return out;
  }

  /**
   * Stand je Sprache für Listen: [{ lang, state: 'complete' | 'partial' | 'missing' }]
   * entity: deutsche Werte; stored: { [lang]: Werte }
   */
  function status(entity, stored) {
    const need = names.filter((n) => entity[n] != null && entity[n] !== '' && !(Array.isArray(entity[n]) && !entity[n].length));
    return i18n.others().map((lang) => {
      const row = stored && stored[lang];
      const have = need.filter((n) => row && row[n] != null && row[n] !== '').length;
      return { lang, state: !need.length || have === need.length ? 'complete' : have ? 'partial' : 'missing' };
    });
  }

  return { fields: names, allFor, of, forLang, apply, read, save, copy, form, status };
}

module.exports = { create };
