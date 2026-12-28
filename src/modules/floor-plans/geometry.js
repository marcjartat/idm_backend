// Fläche und Ausmaße eines SVG-Pfads, ohne Datenbank und Browser. Kurven werden in kurze Strecken zerlegt.

const STEPS = 24;

/** Bogen (A) als Punkte, Umrechnung wie in der SVG-Spezifikation */
function arc([x1, y1], rx, ry, deg, large, sweep, [x2, y2]) {
  rx = Math.abs(rx); ry = Math.abs(ry);
  if (!rx || !ry || (x1 === x2 && y1 === y2)) return [[x2, y2]];
  const phi = (deg * Math.PI) / 180;
  const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
  const dx = (x1 - x2) / 2; const dy = (y1 - y2) / 2;
  const px = cos * dx + sin * dy; const py = -sin * dx + cos * dy;
  const grow = Math.sqrt((px / rx) ** 2 + (py / ry) ** 2);
  if (grow > 1) { rx *= grow; ry *= grow; }
  const q = (rx * py) ** 2 + (ry * px) ** 2;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, ((rx * ry) ** 2 - q) / q));
  const cxp = (k * rx * py) / ry; const cyp = (-k * ry * px) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2; const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const from = Math.atan2((py - cyp) / ry, (px - cxp) / rx);
  let turn = Math.atan2((-py - cyp) / ry, (-px - cxp) / rx) - from;
  if (sweep && turn < 0) turn += 2 * Math.PI;
  if (!sweep && turn > 0) turn -= 2 * Math.PI;
  return Array.from({ length: STEPS }, (_, i) => {
    const a = from + (turn * (i + 1)) / STEPS;
    return [cx + rx * Math.cos(a) * cos - ry * Math.sin(a) * sin, cy + rx * Math.cos(a) * sin + ry * Math.sin(a) * cos];
  });
}

/** Pfad → [[Punkte]] je Teilpfad */
function polygons(d) {
  let i = 0;
  const skip = () => { while (i < d.length && /[\s,]/.test(d[i])) i += 1; };
  const NUM = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/y;
  const num = () => { skip(); NUM.lastIndex = i; const m = NUM.exec(d); if (!m) throw new Error('Pfad nicht lesbar'); i = NUM.lastIndex; return Number(m[0]); };
  const flag = () => { skip(); const c = d[i]; if (c !== '0' && c !== '1') throw new Error('Pfad nicht lesbar'); i += 1; return c === '1'; };
  const more = () => { skip(); return i < d.length && /[-+.\d]/.test(d[i]); };

  const out = [];
  let cur = null;
  let at = [0, 0];
  let begin = [0, 0];
  let ctrl = null; // letzter Kontrollpunkt für S und T
  let kind = '';
  const add = (p) => { if (!cur) { cur = [at]; out.push(cur); } cur.push(p); at = p; };
  const curve = (pts) => {
    const from = at;
    const all = [from, ...pts];
    for (let s = 1; s <= STEPS; s += 1) {
      const t = s / STEPS;
      let level = all;
      while (level.length > 1) level = level.slice(1).map((p, n) => [level[n][0] + (p[0] - level[n][0]) * t, level[n][1] + (p[1] - level[n][1]) * t]);
      add(level[0]);
    }
  };
  while (skip(), i < d.length) {
    const cmd = d[i];
    if (!/[a-zA-Z]/.test(cmd)) throw new Error('Pfad nicht lesbar');
    i += 1;
    const up = cmd.toUpperCase();
    const rel = cmd !== up;
    const pt = () => { const x = num(); const y = num(); return rel ? [x + at[0], y + at[1]] : [x, y]; };
    if (up === 'Z') { at = begin; cur = null; ctrl = null; kind = 'Z'; continue; }
    let first = true;
    do {
      const mirror = (kinds) => (ctrl && kinds.includes(kind) ? [2 * at[0] - ctrl[0], 2 * at[1] - ctrl[1]] : at);
      let next = null;
      if (up === 'M') { const p = pt(); if (first) { at = p; begin = p; cur = [p]; out.push(cur); } else add(p); }
      else if (up === 'L') add(pt());
      else if (up === 'H') { const x = num(); add([rel ? at[0] + x : x, at[1]]); }
      else if (up === 'V') { const y = num(); add([at[0], rel ? at[1] + y : y]); }
      else if (up === 'C') { const a = pt(); const b = pt(); const e = pt(); curve([a, b, e]); next = b; }
      else if (up === 'S') { const a = mirror('CS'); const b = pt(); const e = pt(); curve([a, b, e]); next = b; }
      else if (up === 'Q') { const a = pt(); const e = pt(); curve([a, e]); next = a; }
      else if (up === 'T') { const a = mirror('QT'); const e = pt(); curve([a, e]); next = a; }
      else if (up === 'A') { const rx = num(); const ry = num(); const deg = num(); const l = flag(); const s = flag(); const from = at; const e = pt(); for (const p of arc(from, rx, ry, deg, l, s, e)) add(p); }
      else throw new Error('Pfad nicht lesbar');
      ctrl = next; kind = up; first = false;
    } while (more());
  }
  return out.filter((p) => p.length > 2);
}

const signed = (p) => p.reduce((s, [x, y], n) => { const [u, v] = p[(n + 1) % p.length]; return s + x * v - u * y; }, 0) / 2;

function inside([x, y], poly) {
  let hit = false;
  for (let a = 0, b = poly.length - 1; a < poly.length; b = a, a += 1) {
    const [xa, ya] = poly[a]; const [xb, yb] = poly[b];
    if ((ya > y) !== (yb > y) && x < ((xb - xa) * (y - ya)) / (yb - ya) + xa) hit = !hit;
  }
  return hit;
}

/** Konvexe Hülle (Andrew) */
function hull(points) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list) => {
    const h = [];
    for (const q of list) {
      while (h.length > 1 && (h[h.length - 1][0] - h[h.length - 2][0]) * (q[1] - h[h.length - 2][1]) - (h[h.length - 1][1] - h[h.length - 2][1]) * (q[0] - h[h.length - 2][0]) <= 0) h.pop();
      h.push(q);
    }
    return h.slice(0, -1);
  };
  return [...half(p), ...half(p.reverse())];
}

/** Seiten des kleinsten umschließenden Rechtecks → [lang, kurz]; so stimmen auch schräg liegende Räume */
function sides(points) {
  const h = hull(points);
  let best = null;
  h.forEach(([x, y], n) => {
    const [u, v] = h[(n + 1) % h.length];
    const len = Math.hypot(u - x, v - y);
    if (!len) return;
    const [ex, ey] = [(u - x) / len, (v - y) / len];
    const along = h.map((p) => p[0] * ex + p[1] * ey); const across = h.map((p) => p[1] * ex - p[0] * ey);
    const s = [Math.max(...along) - Math.min(...along), Math.max(...across) - Math.min(...across)].sort((a, b) => b - a);
    if (!best || s[0] * s[1] < best[0] * best[1]) best = s;
  });
  return best || [0, 0];
}

/** Pfad samt Matrix ('a b c d e f' oder null) → { area, length, width } in Einheiten des Plans oder null, wenn er keine Fläche hat */
function measure(path, matrix) {
  let polys;
  try { polys = polygons(path); } catch (err) { return null; }
  const [a, b, c, d, e, f] = matrix ? matrix.split(' ').map(Number) : [1, 0, 0, 1, 0, 0];
  polys = polys.map((p) => p.map(([x, y]) => [a * x + c * y + e, b * x + d * y + f])).map((p) => ({ p, s: signed(p) })).filter((x) => x.s).sort((x, y) => Math.abs(y.s) - Math.abs(x.s));
  if (!polys.length) return null;
  // Teilpfad in einem größeren: gegenläufig ist er ein Loch, gleichläufig schon mitgezählt (Füllregel „nonzero“)
  let area = 0;
  polys.forEach(({ p, s }, n) => {
    const outer = polys.slice(0, n).find((o) => inside(p[0], o.p));
    if (!outer) area += Math.abs(s); else if (Math.sign(outer.s) !== Math.sign(s)) area -= Math.abs(s);
  });
  const [length, width] = sides(polys.flatMap((x) => x.p));
  return area > 0 ? { area, length, width } : null;
}

module.exports = { measure };
