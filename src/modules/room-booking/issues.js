// Konflikte zwischen gleichzeitigen Belegungen, ohne Datenbank.
//
// Belegung: { source, kind: 'occurrence' | 'rental' | 'block', start, end (ms), ids: [Orte] }
//   source fasst zusammen, was zusammengehört (alle Tage eines Termins); innerhalb gibt es keine Konflikte.
// ctx: { family(id) → [ids samt Unterorten], noise: [[a, b]], effectsFor(gruppen) → [{ cut: [{ id }] }] oder null }

const overlap = (a, b) => a.start < b.end && b.start < a.end;

/**
 * → [{ type: 'double' | 'noise' | 'cut', a, b, rooms: [ids] }]
 *   double: a und b belegen dieselben Räume; noise: laute Nachbarn; cut: rooms von a sind nicht erreichbar, b: [Verursacher]
 * focus: nur Konflikte, an denen diese source beteiligt ist
 */
async function findIssues(items, ctx, focus = null) {
  const out = [];
  const rooms = new Map(items.map((x) => [x, new Set(x.ids.flatMap(ctx.family))]));
  const touches = (...list) => !focus || list.some((x) => x.source === focus);

  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const [a, b] = [items[i], items[j]];
      if (a.source === b.source || !touches(a, b) || !overlap(a, b) || (a.kind === 'block' && b.kind === 'block')) continue;
      const [ra, rb] = [rooms.get(a), rooms.get(b)];
      // Genannt wird der engere Ort: der Raum, nicht das Gebäude, das ihn enthält
      const shared = [...new Set([...a.ids.filter((id) => rb.has(id)), ...b.ids.filter((id) => ra.has(id))])];
      if (shared.length) { out.push({ type: 'double', a, b, rooms: shared }); continue; } // sagt schon alles über dieses Paar
      if (a.kind === 'block' || b.kind === 'block') continue; // ein gesperrter Raum macht keinen Lärm
      for (const [x, y] of ctx.noise) if ((ra.has(x) && rb.has(y)) || (ra.has(y) && rb.has(x))) out.push({ type: 'noise', a, b, rooms: [x, y] });
    }
  }

  // Erreichbarkeit: Ist a noch erreichbar, während alle anderen gleichzeitig belegt sind?
  const jobs = [];
  for (const a of items) {
    if (a.kind === 'block') continue;
    const rest = items.filter((b) => b.source !== a.source && overlap(a, b) && !b.ids.some((id) => rooms.get(a).has(id)) && !a.ids.some((id) => rooms.get(b).has(id)));
    if (rest.length && touches(a, ...rest)) jobs.push({ a, rest });
  }
  const groups = jobs.flatMap(({ rest }) => [rest.flatMap((b) => b.ids), ...rest.map((b) => b.ids)]);
  const effects = groups.length ? await ctx.effectsFor(groups) : null;
  if (effects) {
    let n = 0;
    for (const { a, rest } of jobs) {
      const mine = (e) => e.cut.map((x) => x.id).filter((id) => rooms.get(a).has(id));
      const cut = mine(effects[n++]);
      const alone = rest.filter(() => mine(effects[n++]).length);
      if (!cut.length) continue;
      const by = alone.length ? alone : rest;
      if (touches(a, ...by)) out.push({ type: 'cut', a, b: by, rooms: cut });
    }
  }
  return out;
}

/** Zeitraum in Abschnitte teilen, in denen sich nichts ändert → [[Belegungen]] */
function slices(items, start, end) {
  const marks = [...new Set([start, end, ...items.flatMap((x) => [x.start, x.end])])].filter((t) => t >= start && t <= end).sort((a, b) => a - b);
  return marks.slice(0, -1).map((t, i) => items.filter((x) => x.start < marks[i + 1] && x.end > t)).filter((l) => l.length);
}

module.exports = { findIssues, slices, overlap };
