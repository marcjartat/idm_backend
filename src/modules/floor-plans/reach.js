// Erreichbarkeit von Räumen, ohne Datenbank. Eine Regel: Ein Raum ist nur nutzbar, wenn ein Weg von einem Eingang zu ihm führt,
// der keinen fremd belegten Raum durchquert. Durchgangsräume dürfen immer durchquert werden.
//
// graph: { links: [{ a, b }] (b = null: Eingang von außen), passages: Set, family: (id) => [ids] }
// family liefert den Ort samt Unterorten: Wer ein Stockwerk belegt, belegt alle Räume darin.

/** Alle erreichbaren Orte. blocked: fremd belegte Orte */
function reachable(graph, blocked = new Set()) {
  const next = new Map();
  const add = (from, to) => { if (!next.has(from)) next.set(from, []); next.get(from).push(to); };
  const open = (id) => !blocked.has(id) || graph.passages.has(id);
  const seen = new Set();
  const queue = [];
  const visit = (id) => { if (!seen.has(id) && open(id)) { seen.add(id); queue.push(id); } };
  for (const l of graph.links) if (l.b) { add(l.a, l.b); add(l.b, l.a); }
  for (const l of graph.links) if (!l.b) visit(l.a);
  while (queue.length) for (const id of next.get(queue.shift()) || []) visit(id);
  return seen;
}

const familyOf = (graph, ids) => new Set(ids.flatMap((id) => graph.family(id)));

/**
 * Was fällt weg, wenn diese Orte gemeinsam belegt sind?
 * cut:    nicht mehr erreichbar
 * needed: einzeln nicht mehr an andere vergebbar, weil sonst ein belegter Ort abgeschnitten wäre
 * Orte ohne erfassten Weg von einem Eingang bleiben außen vor: Über sie ist nichts bekannt.
 */
function effects(graph, ids) {
  const own = familyOf(graph, ids);
  const known = reachable(graph);
  const left = reachable(graph, own);
  const cut = [...known].filter((id) => !own.has(id) && !left.has(id));
  const goals = [...own].filter((id) => known.has(id));
  const needed = [...known].filter((id) => {
    if (own.has(id) || graph.passages.has(id) || cut.includes(id)) return false;
    const other = new Set([...familyOf(graph, [id])].filter((x) => !own.has(x)));
    const r = reachable(graph, other);
    return goals.some((g) => !r.has(g));
  });
  return { cut, needed };
}

/** Orte, die man vom ersten aus nicht erreicht, ohne die Gruppe (oder Durchgangsräume) zu verlassen */
function apart(graph, ids) {
  const owner = new Map();
  for (const id of ids) for (const x of graph.family(id)) owner.set(x, id);
  const inside = (x) => x && (owner.has(x) || graph.passages.has(x));
  const seen = new Set(ids.slice(0, 1));
  const node = (x) => owner.get(x) || x;
  for (let grew = true; grew;) {
    grew = false;
    for (const { a, b } of graph.links) {
      if (!inside(a) || !inside(b) || seen.has(node(a)) === seen.has(node(b))) continue;
      seen.add(node(a)).add(node(b));
      grew = true;
    }
  }
  return ids.filter((id) => !seen.has(id));
}

module.exports = {
  apart, reachable, effects };
