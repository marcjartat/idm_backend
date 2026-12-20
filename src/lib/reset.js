// Arbeitsdaten löschen (System › Daten zurücksetzen): z. B. nach der Testphase vor dem Echtbetrieb.
// Module melden hier an, was zu ihren Arbeitsdaten gehört. Einstellungen, Texte, Übersetzungen, Orte,
// Preisgruppen, Kategorien, Inhaltsfelder, Benutzer usw. melden sie nicht an; die bleiben erhalten.
//
// registerPart({
//   key: 'bookings', label: 'Buchungen', hint, order: 20,      Reihenfolge beim Löschen (Abhängigkeiten zuerst)
//   optional: false, default: true,                            optional: zum Abwählen; default: vorausgewählt
//   async count(conn) → Zahl                                    für die Übersicht
//   async run(conn, ctx)                                        löschen, wenn gewählt (bzw. immer, wenn nicht optional)
//   async always(conn, ctx)                                     läuft auch, wenn nicht gewählt (z. B. Verweise auf gelöschte Daten)
// })
// ctx: { selected: Set der gewählten keys, files: Set von Datei-ids, die danach gelöscht werden, wenn nichts mehr auf sie verweist }
const db = require('../db/pool');

const parts = new Map();

function registerPart(p) {
  if (parts.has(p.key)) throw new Error(`Teil ${p.key} ist doppelt angemeldet`);
  parts.set(p.key, { optional: false, default: true, order: 50, ...p });
}

const list = () => [...parts.values()].sort((a, b) => a.order - b.order);

/** Übersicht: [{ key, label, hint, optional, default, count }] */
async function overview() {
  const out = [];
  for (const p of list()) {
    out.push({ key: p.key, label: p.label, hint: p.hint || null, optional: p.optional, default: p.default, count: p.count ? await p.count(db) : null });
  }
  return out;
}

/** Löscht die gewählten Teile (Pflichtteile immer) in einer Transaktion. keys: gewählte optionale Teile. → Übersicht vorher */
async function run(keys) {
  const before = await overview();
  const selected = new Set(list().filter((p) => !p.optional || keys.includes(p.key)).map((p) => p.key));
  const ctx = { selected, files: new Set() };
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    for (const p of list()) {
      if (selected.has(p.key)) await p.run(conn, ctx);
      else if (p.always) await p.always(conn, ctx);
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
  // Dateien erst nach dem Commit, und nur, wenn kein Modul mehr auf sie verweist
  const files = require('../modules/files');
  let removed = 0;
  for (const id of ctx.files) if (id && (await files.deleteIfUnreferenced(id))) removed += 1;
  return { parts: before.filter((p) => selected.has(p.key)), files: removed };
}

/** Datei-ids aus einer Abfrage in ctx.files merken */
async function collectFiles(conn, ctx, sql, params = []) {
  const [rows] = await conn.query(sql, params);
  for (const r of rows) ctx.files.add(r.id);
}

const count = (sql) => async (conn) => Number((await conn.query(sql))[0][0].n);

module.exports = { registerPart, list, overview, run, collectFiles, count };
