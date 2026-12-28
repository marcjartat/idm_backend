// Raumplan: Ansicht und Editor. Das Bild liegt unten, die Flächen als eigenes SVG im selben Koordinatensystem darüber.
// Im Editor steckt ein SVG-Plan in einem Shadow Root: Seine Formen sind anklickbar, seine Stile bleiben unter sich.
(() => {
  const root = document.querySelector('[data-floor-plan]');
  if (!root) return;
  const editing = root.dataset.floorPlan === 'edit';
  let data = JSON.parse(document.getElementById('fp-data').textContent);
  const NS = 'http://www.w3.org/2000/svg';
  const $ = (s) => root.querySelector(s);
  const [vx, vy, vw, vh] = data.plan.viewBox;
  const url = `/admin/floor-plans/${data.plan.id}`;
  const stage = $('[data-stage]');
  const scroll = $('[data-scroll]');
  const byId = (id) => data.locations.find((l) => l.id === id);
  const make = (name, attrs, parent) => {
    const el = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
    if (parent) parent.append(el);
    return el;
  };
  const html = (name, props, ...children) => { const el = Object.assign(document.createElement(name), props); el.append(...children); return el; };

  /* ---------- Bühne ---------- */

  stage.style.aspectRatio = `${vw} / ${vh}`;
  let planSvg = null; // nur im Editor bei SVG-Plänen
  const overlay = make('svg', { viewBox: `${vx} ${vy} ${vw} ${vh}`, class: 'fp-overlay' });
  const shapes = make('g', {}, overlay);
  const names = make('g', { class: 'fp-names' }, overlay);
  const doors = make('g', { class: 'fp-doors' }, overlay);
  const lines = make('g', { class: 'fp-lines' }, overlay);
  const draft = make('g', { class: 'fp-draft' }, overlay);
  let tool = null; // Werkzeug des Editors; in der Ansicht immer null
  let probe = null; // Ansicht: Belegung durchspielen → Menge gewählter Orte

  async function loadImage() {
    const src = `${url}/image?v=${data.plan.version}`;
    if (editing && data.plan.svg) {
      const res = await fetch(src);
      if (!res.ok) throw new Error();
      const doc = new DOMParser().parseFromString(await res.text(), 'image/svg+xml');
      if (doc.documentElement.localName !== 'svg') throw new Error();
      const host = html('div', { className: 'fp-image' });
      const shadow = host.attachShadow({ mode: 'open' });
      planSvg = document.importNode(doc.documentElement, true);
      shadow.append(planSvg, html('style', { textContent: 'svg{display:block;width:100%;height:100%}rect,path,circle,ellipse,polygon,polyline{pointer-events:all}' }));
      stage.prepend(host);
    } else {
      stage.prepend(html('img', { className: 'fp-image', src, alt: '' }));
    }
  }
  stage.append(overlay);

  let zoom = 1;
  function setZoom(z, at) {
    const next = Math.min(8, Math.max(1, z));
    const r = scroll.getBoundingClientRect();
    const px = at ? at.clientX - r.left : r.width / 2;
    const py = at ? at.clientY - r.top : r.height / 2;
    const f = next / zoom;
    const left = (scroll.scrollLeft + px) * f - px;
    const top = (scroll.scrollTop + py) * f - py;
    zoom = next;
    stage.style.width = `${zoom * 100}%`;
    scroll.scrollLeft = left;
    scroll.scrollTop = top;
    drawNames();
    drawDoors();
  }
  root.querySelectorAll('[data-zoom]').forEach((b) => b.addEventListener('click', () => {
    const d = Number(b.dataset.zoom);
    setZoom(d ? zoom * (d > 0 ? 1.5 : 1 / 1.5) : 1);
  }));
  scroll.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    setZoom(zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e);
  }, { passive: false });

  /* ---------- Flächen, Namen, Listen ---------- */

  let selected = null; // id der gewählten Fläche
  const areaEls = new Map();
  const transform = (a) => (a.matrix ? { transform: `matrix(${a.matrix})` } : {});

  function drawAreas() {
    shapes.replaceChildren();
    areaEls.clear();
    for (const a of data.areas) {
      const l = byId(a.location_id);
      const target = !editing && l.plan;
      const wrap = make(target ? 'a' : 'g', { class: `fp-area${a.id === selected ? ' on' : ''}${target ? ' deeper' : ''}`, 'aria-label': target ? `${l.name}: Plan öffnen` : l.name }, shapes);
      if (target) wrap.setAttribute('href', `/admin/floor-plans/${l.plan.id}`);
      else {
        wrap.setAttribute('tabindex', '0');
        wrap.setAttribute('role', 'button');
        wrap.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && !probe) { e.preventDefault(); select(a.id); } });
        wrap.addEventListener('click', () => { if (!tool && !probe) select(a.id); });
      }
      wrap.dataset.place = a.location_id;
      make('title', {}, wrap).textContent = target ? `${l.name} – Plan öffnen` : l.name;
      const p = make('path', { d: a.path, ...transform(a) }, wrap);
      if (l.badge) p.style.setProperty('--area', l.badge.bg);
      areaEls.set(a.id, wrap);
    }
    drawNames();
  }

  function drawNames() {
    names.replaceChildren();
    if (!$('[data-names]').checked || !stage.clientWidth) return;
    const size = (12 * vw) / stage.clientWidth; // auf dem Bildschirm immer 12 px
    for (const a of data.areas) {
      const b = boxOf(areaEls.get(a.id));
      const t = make('text', { x: b.x + b.width / 2, y: b.y + b.height / 2, 'font-size': size, 'stroke-width': size / 4 }, names);
      t.textContent = byId(a.location_id).name;
    }
  }
  $('[data-names]').addEventListener('change', drawNames);
  window.addEventListener('resize', () => { drawNames(); drawDoors(); });
  const boxOf = (el) => el.getBBox();

  /* ---------- Zugänge ---------- */

  const place = (id) => data.access.places.find((p) => p.id === id) || byId(id) || { name: '?', path: '?' };
  /** Punkte am Rand aller Flächen eines Orts, im Koordinatensystem des Plans */
  function outline(id) {
    const out = [];
    for (const a of data.areas.filter((x) => x.location_id === id)) {
      const p = areaEls.get(a.id).querySelector('path');
      const m = a.matrix ? new DOMMatrix(a.matrix.split(' ').map(Number)) : new DOMMatrix();
      const length = p.getTotalLength();
      for (let i = 0; i < 160; i += 1) { const q = p.getPointAtLength((length * i) / 160); out.push(new DOMPoint(q.x, q.y).matrixTransform(m)); }
    }
    return out;
  }
  const gap = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
  const nearest = (p, list) => list.reduce((best, q) => (gap(p, q) < gap(p, best) ? q : best), list[0]);
  const mean = (list) => ({ x: list.reduce((s, p) => s + p.x, 0) / list.length, y: list.reduce((s, p) => s + p.y, 0) / list.length });
  /** Lage einer Tür: gespeichert, sonst die Mitte der gemeinsamen Wand */
  function doorAt(l) {
    if (l.x != null && l.plan_id === data.plan.id) return { x: l.x, y: l.y };
    const a = outline(l.a);
    if (!l.b) return a.length ? a.reduce((low, p) => (p.y > low.y ? p : low), a[0]) : null;
    const b = outline(l.b);
    if (!a.length || !b.length) return null; // der andere Ort liegt auf einem anderen Plan
    const pairs = a.map((p) => { const q = nearest(p, b); return { d: gap(p, q), x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }; });
    const min = Math.min(...pairs.map((p) => p.d));
    return mean(pairs.filter((p) => p.d <= min + vw * 0.004));
  }
  const doorText = (l) => (l.b ? `Zugang: ${place(l.a).name} – ${place(l.b).name}` : `Eingang: ${place(l.a).name}`);
  function drawDoors() {
    doors.replaceChildren();
    if ((!editing && !probe) || !stage.clientWidth) return;
    const r = (8 * vw) / stage.clientWidth;
    for (const l of data.access.links) {
      const p = doorAt(l);
      if (!p) continue;
      const g = make('g', { class: l.b ? 'door' : 'door entry', transform: `translate(${p.x} ${p.y}) scale(${r})` }, doors);
      make('title', {}, g).textContent = doorText(l);
      make('circle', { r: 1 }, g);
      make('path', { d: l.b ? 'M-.55 0H.55M-.55 0l.3-.3M-.55 0l.3 .3M.55 0l-.3-.3M.55 0l-.3 .3' : 'M0 .55V-.5M-.4-.1L0-.5L.4-.1' }, g);
      if (editing) dragDoor(g, l);
    }
  }

  function listItem(l, onClick, extra) {
    const b = html('button', { type: 'button', className: 'linklike', textContent: l.path });
    b.addEventListener('click', onClick);
    return html('li', {}, b, ' ', html('span', { className: 'muted small', textContent: [l.type, l.active ? '' : 'deaktiviert', extra].filter(Boolean).join(' · ') }));
  }

  function drawLists() {
    const items = data.areas.map((a) => ({ a, l: byId(a.location_id) })).sort((x, y) => x.l.path.localeCompare(y.l.path, 'de'));
    $('[data-list]').replaceChildren(...items.map(({ a, l }) => {
      const li = listItem(l, () => select(a.id, true), [l.capacity ? `${l.capacity} Plätze` : '', l.size].filter(Boolean).join(' · '));
      if (l.plan && !editing) li.append(' ', html('a', { href: `/admin/floor-plans/${l.plan.id}`, className: 'small', textContent: 'Plan öffnen' }));
      if (a.id === selected) li.classList.add('on');
      li.addEventListener('mouseenter', () => areaEls.get(a.id).classList.add('hover'));
      li.addEventListener('mouseleave', () => areaEls.get(a.id) && areaEls.get(a.id).classList.remove('hover'));
      return li;
    }));
    if (!editing) return;
    const marked = new Set(data.areas.map((a) => a.location_id));
    const missing = data.locations.filter((l) => l.id !== data.home && !marked.has(l.id));
    $('[data-missing]').replaceChildren(...(missing.length
      ? missing.map((l) => { const li = listItem(l, () => { wanted = wanted === l.id ? null : l.id; close(); setTool(tool || firstTool); }); if (wanted === l.id) li.classList.add('on'); return li; })
      : [html('li', { className: 'muted small', textContent: 'Alle Unterorte sind eingezeichnet.' })]));
  }

  function select(id, reveal) {
    if (editing) { openExisting(id); } else { selected = id; showDetail(); }
    drawAreas();
    drawLists();
    if (probe) showProbe();
    if (day) showDay();
    if (reveal && areaEls.get(id)) areaEls.get(id).scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function showDetail() {
    const a = data.areas.find((x) => x.id === selected);
    if (!a) return;
    const l = byId(a.location_id);
    $('[data-detail]').replaceChildren(
      html('h2', { textContent: l.name }),
      html('p', { className: 'small' }, [l.type, l.capacity && `${l.capacity} Plätze`, l.size, l.active ? '' : 'deaktiviert'].filter(Boolean).join(' · '),
        html('br'), html('a', { href: `/admin/locations/${l.id}`, textContent: 'Ort öffnen' }),
        ...(l.plan ? [' · ', html('a', { href: `/admin/floor-plans/${l.plan.id}`, textContent: 'Plan öffnen' })] : [])));
  }

  const redraw = () => { drawAreas(); drawLists(); drawDoors(); };

  /* ---------- Ansicht: Belegung durchspielen ---------- */

  let effects = { cut: [], needed: [] };
  function showProbe() {
    const cut = new Set(effects.cut.map((x) => x.id)); const needed = new Set(effects.needed.map((x) => x.id));
    for (const el of areaEls.values()) {
      const id = el.dataset.place;
      el.classList.toggle('p-own', probe.has(id));
      el.classList.toggle('p-cut', cut.has(id));
      el.classList.toggle('p-needed', needed.has(id));
    }
    const list = (cls, title, items, none) => [html('h3', {}, html('i', { className: `fp-key ${cls}` }), title),
      items.length ? html('ul', { className: 'plain small' }, ...items.map((x) => html('li', { textContent: x.name }))) : html('p', { className: 'small muted', textContent: none })];
    const unknown = data.access.noWay.map((id) => place(id).name);
    const out = [html('h2', { textContent: 'Belegung durchspielen' })];
    if (!probe.size) out.push(html('p', { className: 'small', textContent: 'Einen oder mehrere Räume anklicken: Welche fallen weg, wenn diese gemeinsam gebucht sind?' }));
    else out.push(...list('p-own', 'Gebucht', [...probe].map(place), ''),
      ...list('p-cut', 'Nicht mehr erreichbar', effects.cut, 'Keiner.'),
      ...list('p-needed', 'Als Zugang gebraucht, einzeln nicht mehr buchbar', effects.needed, 'Keiner.'));
    const combine = $('[data-probe]').dataset.combine;
    if (combine && probe.size > 1) out.push(html('p', {}, html('a', { className: 'btn ghost sm', href: `${combine}?rooms=${[...probe].join(',')}`, textContent: 'Als Kombination anlegen' })));
    if (unknown.length) out.push(html('p', { className: 'small muted', textContent: `Ohne erfassten Weg von einem Eingang, daher nicht berücksichtigt: ${unknown.join(', ')}.` }));
    $('[data-detail]').replaceChildren(...out);
  }

  /* ---------- Ansicht: Belegung an einem Tag (Modul Raumbuchung) ---------- */

  const DAY = [['busy', 'p-own', 'Belegt'], ['part', 'p-part', 'Teilweise belegt'], ['cut', 'p-cut', 'Zeitweise nicht erreichbar'], ['needed', 'p-needed', 'Als Zugang gebraucht'], ['free', 'p-free', 'Frei']];
  const dayBox = $('[data-occupancy]');
  let day = null; // { date, label, places }
  let dayAsked = 0;
  function paintDay() {
    for (const el of areaEls.values()) {
      const s = day && day.places[el.dataset.place];
      for (const [key, cls] of DAY) el.classList.toggle(cls, !!s && s.state === key);
    }
  }
  function showDay() {
    paintDay();
    const ids = [...new Set(data.areas.map((a) => a.location_id))].filter((id) => day.places[id]).sort((a, b) => place(a).name.localeCompare(place(b).name, 'de'));
    const out = [html('h2', { textContent: `Belegung am ${day.label}` })];
    for (const [key, cls, title] of DAY) {
      const list = ids.filter((id) => day.places[id].state === key);
      if (!list.length) continue;
      out.push(html('h3', {}, html('i', { className: `fp-key ${cls}` }), title), html('ul', { className: 'plain small' }, ...list.map((id) => html('li', {}, html('b', { textContent: place(id).name }),
        ...day.places[id].entries.flatMap((e) => [html('br'), `${e.time} `, html('a', { href: e.href, textContent: e.title }), e.kind === 'block' ? ' (gesperrt)' : e.draft ? ' (Entwurf)' : ''])))));
    }
    out.push(html('p', { className: 'small' }, html('a', { href: `/admin/rooms/occupancy?datum=${day.date}`, textContent: 'Zur Übersicht der Belegung' })));
    $('[data-detail]').replaceChildren(...out);
  }
  function endDay() {
    dayAsked += 1;
    if (dayBox) $('[data-day-on]').checked = false;
    if (day) { day = null; paintDay(); $('[data-detail]').replaceChildren(); }
  }
  async function loadDay() {
    dayAsked += 1;
    const mine = dayAsked;
    let next;
    try { const res = await fetch(`${dayBox.dataset.occupancy}?datum=${$('[data-day]').value}`, { headers: { Accept: 'application/json' } }); if (!res.ok) throw new Error(); next = await res.json(); } catch (err) {
      if (mine === dayAsked) { endDay(); $('[data-detail]').replaceChildren(html('p', { className: 'errmsg', textContent: 'Die Belegung konnte nicht geladen werden.' })); }
      return;
    }
    if (mine !== dayAsked) return;
    day = next;
    $('[data-day]').value = day.date;
    showDay();
  }
  if (dayBox) {
    const start = () => { if (probe) $('[data-probe]').click(); selected = null; redraw(); $('[data-day-on]').checked = true; loadDay(); };
    $('[data-day-on]').addEventListener('change', (e) => { if (e.target.checked) start(); else endDay(); });
    $('[data-day]').addEventListener('change', (e) => { if (e.target.value) start(); });
  }

  let asked = 0;
  async function toggleProbe(id) {
    if (probe.has(id)) probe.delete(id); else probe.add(id);
    asked += 1;
    const mine = asked;
    let next = { cut: [], needed: [] };
    if (probe.size) {
      try { const res = await fetch(`${url}/effects?ids=${[...probe].join(',')}`); if (!res.ok) throw new Error(); next = await res.json(); } catch (err) {
        if (mine === asked && probe) { effects = next; showProbe(); $('[data-detail]').append(html('p', { className: 'errmsg', textContent: 'Die Folgen konnten nicht geladen werden.' })); }
        return;
      }
    }
    if (mine !== asked || !probe) return;
    effects = next;
    showProbe();
  }
  if (!editing) {
    const button = $('[data-probe]');
    button.addEventListener('click', () => {
      endDay();
      probe = probe ? null : new Set();
      asked += 1;
      effects = { cut: [], needed: [] };
      selected = null;
      button.setAttribute('aria-pressed', String(!!probe));
      redraw();
      if (probe) showProbe(); else $('[data-detail]').replaceChildren();
    });
    // Vor den Links der Flächen: beim Durchspielen führt ein Klick nicht eine Ebene tiefer
    const pick = (e) => {
      const el = probe && e.target.closest('.fp-area');
      if (!el || (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      toggleProbe(el.dataset.place);
    };
    overlay.addEventListener('click', pick);
    overlay.addEventListener('keydown', pick);
  }

  if (!editing) {
    loadImage().catch(() => {});
    redraw();
    return;
  }

  /* ========== Editor ========== */

  const form = $('[data-assign]');
  const field = (n) => form.elements[n];
  const firstTool = data.plan.svg ? 'pick' : 'rect';
  let doorFrom = null; // erster Raum beim Verbinden
  let wanted = null; // Ort, der als Nächstes eingezeichnet wird
  let current = null; // { path, matrix, id?, replace? }: im Formular offen
  let stack = []; // Formen unter dem Mauszeiger, kleinste zuerst
  let points = []; // Vieleck
  let start = null; // Rechteck, Strecke
  let strip = null; // gemessene Strecke [x1, y1, x2, y2], wartet auf ihre Länge
  let busy = false;

  const HELP = {
    pick: 'Auf eine Form im Plan klicken. Liegt etwas darüber, lässt sich danach die nächstgrößere Form wählen.',
    rect: 'Mit gedrückter Maustaste ein Rechteck aufziehen.',
    polygon: 'Ecken nacheinander anklicken. Fertig: ersten Punkt oder Eingabetaste. Rücktaste: ein Punkt zurück. Esc: abbrechen.',
    door: 'Zwei Räume nacheinander anklicken, zwischen denen man direkt gehen kann.',
    measure: 'Entlang einer Wand mit bekannter Länge eine Linie ziehen. Je länger die Strecke, desto genauer.',
    entry: 'Den Raum dort anklicken, wo man von außen oder von einem frei zugänglichen Gang hineinkommt.',
  };
  function setTool(t) {
    tool = t;
    doorFrom = null;
    points = []; start = null; strip = null;
    draft.replaceChildren();
    showMeasure();
    root.querySelectorAll('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === tool)));
    overlay.classList.toggle('drawing', !!tool);
    const who = wanted ? `„${byId(wanted).name}“ einzeichnen: ` : '';
    help(tool ? who + HELP[tool] : 'Eine Fläche anklicken, um sie zu ändern, oder oben ein Werkzeug wählen.');
    markFrom();
    drawLists();
  }
  root.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => {
    const next = tool === b.dataset.tool ? null : b.dataset.tool;
    if (!current || !current.replace) close();
    if (!next) wanted = null;
    setTool(next);
  }));

  const round = (n) => Math.round(n * 100) / 100;
  function toPlan(e) {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(overlay.getScreenCTM().inverse());
    return [round(Math.min(vx + vw, Math.max(vx, p.x))), round(Math.min(vy + vh, Math.max(vy, p.y)))];
  }

  /* ---------- Formen des Plans ---------- */

  const num = (el, n) => (el[n] && el[n].baseVal ? el[n].baseVal.value : 0);
  function pathOf(el) {
    switch (el.localName) {
      case 'path': return el.getAttribute('d');
      case 'rect': { const x = num(el, 'x'); const y = num(el, 'y'); const w = num(el, 'width'); const h = num(el, 'height'); return w && h ? `M${x} ${y}h${w}v${h}h${-w}Z` : null; }
      case 'circle': case 'ellipse': {
        const rx = num(el, el.localName === 'circle' ? 'r' : 'rx'); const ry = num(el, el.localName === 'circle' ? 'r' : 'ry');
        return rx && ry ? `M${num(el, 'cx') - rx} ${num(el, 'cy')}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0Z` : null;
      }
      case 'polygon': case 'polyline': { const p = [...el.points].map((q) => `${q.x} ${q.y}`); return p.length > 2 ? `M${p.join('L')}Z` : null; }
      default: return null;
    }
  }
  const matrixOf = (el) => planSvg.getScreenCTM().inverse().multiply(el.getScreenCTM());
  function boundsOf(el) {
    const b = el.getBBox(); const m = matrixOf(el);
    const c = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]].map(([x, y]) => new DOMPoint(x, y).matrixTransform(m));
    const xs = c.map((p) => p.x); const ys = c.map((p) => p.y);
    return { x: Math.min(...xs), y: Math.min(...ys), r: Math.max(...xs), b: Math.max(...ys) };
  }
  function shapesAt(e) {
    const all = planSvg.getRootNode().elementsFromPoint(e.clientX, e.clientY).filter((el) => planSvg.contains(el) && pathOf(el));
    const size = (el) => { const b = boundsOf(el); return (b.r - b.x) * (b.b - b.y); };
    return all.map((el) => ({ el, size: size(el) })).filter((s) => s.size > 0).sort((a, b) => a.size - b.size).map((s) => s.el);
  }
  function shapeOf(el) {
    const m = matrixOf(el);
    const v = [m.a, m.b, m.c, m.d, m.e, m.f].map((n) => Number(n.toFixed(6)));
    return { path: pathOf(el), matrix: v.join(' ') === '1 0 0 1 0 0' ? null : v.join(' ') };
  }

  /* ---------- Namen aus den Beschriftungen ---------- */

  let labels = null;
  /** Beschriftungen des Plans; untereinander stehende Zeilen gehören zusammen */
  function planLabels() {
    if (labels || !planSvg) return labels || [];
    const lines = [...planSvg.querySelectorAll('text')].map((el) => ({ text: el.textContent.replace(/\s+/g, ' ').trim(), ...boundsOf(el), size: el.getBBox().height * Math.hypot(matrixOf(el).a, matrixOf(el).b) }))
      .filter((t) => /\p{L}{2}/u.test(t.text)).sort((a, b) => a.y - b.y);
    labels = [];
    for (const t of lines) {
      const above = labels.find((l) => Math.abs(l.size - t.size) < t.size * 0.1 && Math.abs(l.x - t.x) < t.size * 0.6 && t.y > l.y && t.y - l.b < t.size * 0.4);
      if (above) Object.assign(above, { text: `${above.text} ${t.text}`, b: t.b, r: Math.max(above.r, t.r) });
      else labels.push({ ...t });
    }
    return labels;
  }
  /** Beschriftung in der Fläche, dazu die nächstgelegenen als Vorschläge */
  function suggest(shape) {
    const p = make('path', { d: shape.path, ...transform(shape) }, draft);
    const inv = p.getScreenCTM().inverse().multiply(overlay.getScreenCTM());
    const b = make('g', {}, draft);
    b.append(p);
    const box = b.getBBox();
    const all = planLabels().map((l) => {
      const cx = (l.x + l.r) / 2; const cy = (l.y + l.b) / 2;
      const dx = Math.max(box.x - l.r, 0, l.x - (box.x + box.width)); const dy = Math.max(box.y - l.b, 0, l.y - (box.y + box.height));
      return { ...l, inside: p.isPointInFill(new DOMPoint(cx, cy).matrixTransform(inv)), distance: Math.hypot(dx, dy) };
    });
    b.remove();
    const inside = all.filter((l) => l.inside).sort((x, y) => y.size - x.size);
    const near = all.filter((l) => !l.inside && l.distance < vw * 0.05).sort((x, y) => x.distance - y.distance);
    return { name: inside.length ? inside[0].text : '', all: [...new Set([...inside, ...near].map((l) => l.text))].slice(0, 4) };
  }

  /* ---------- Zeichnen ---------- */

  function showDraft(shape) {
    draft.replaceChildren();
    if (shape) make('path', { d: shape.path, ...transform(shape) }, draft);
  }
  const rectPath = (a, b) => `M${a[0]} ${a[1]}H${b[0]}V${b[1]}H${a[0]}Z`;
  function drawPoints(cursor) {
    draft.replaceChildren();
    if (!points.length) return;
    make('path', { d: `M${[...points, ...(cursor ? [cursor] : [])].map((p) => p.join(' ')).join('L')}`, class: 'open' }, draft);
    const r = (5 * vw) / stage.clientWidth;
    points.forEach((p, i) => make('circle', { cx: p[0], cy: p[1], r: i ? r * 0.7 : r * 1.3 }, draft));
  }
  function closePolygon() {
    if (points.length < 3) return;
    const shape = { path: `M${points.map((p) => p.join(' ')).join('L')}Z`, matrix: null };
    points = [];
    take(shape);
  }

  overlay.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || (tool !== 'rect' && tool !== 'measure')) return;
    e.preventDefault();
    if (tool === 'measure') { strip = null; showMeasure(); start = toPlan(e); overlay.setPointerCapture(e.pointerId); return; }
    if (!current || !current.replace) close();
    start = toPlan(e);
    overlay.setPointerCapture(e.pointerId);
  });
  overlay.addEventListener('pointermove', (e) => {
    if (tool === 'door' || tool === 'entry') { const a = areaAt(e); areaEls.forEach((el, id) => el.classList.toggle('hover', !!a && a.id === id)); return; }
    if (tool === 'measure' && start) drawStrip(start, toPlan(e));
    else if (tool === 'rect' && start) showDraft({ path: rectPath(start, toPlan(e)) });
    else if (tool === 'polygon' && points.length) drawPoints(toPlan(e));
    else if (tool === 'pick' && (!current || current.replace) && planSvg) { const el = shapesAt(e)[0]; showDraft(el ? shapeOf(el) : null); }
  });
  overlay.addEventListener('pointerleave', () => { if (tool === 'pick' && (!current || current.replace)) showDraft(null); });
  overlay.addEventListener('pointercancel', () => { start = null; showDraft(null); });
  overlay.addEventListener('pointerup', (e) => {
    if (tool === 'measure' && start) { endStrip(start, toPlan(e)); start = null; return; }
    if (tool !== 'rect' || !start) return;
    const a = start; const b = toPlan(e);
    start = null;
    const min = (6 * vw) / stage.clientWidth;
    if (Math.abs(a[0] - b[0]) < min || Math.abs(a[1] - b[1]) < min) { showDraft(null); return; }
    take({ path: rectPath(a, b), matrix: null });
  });
  overlay.addEventListener('click', (e) => {
    if (tool === 'door' || tool === 'entry') { clickDoor(e); return; }
    if (tool === 'pick' && planSvg) {
      stack = shapesAt(e);
      // Schon eingezeichnet: bearbeiten statt doppelt anlegen
      const first = stack.length && (!current || !current.replace) && !wanted ? shapeOf(stack[0]) : null;
      const same = first && data.areas.find((a) => a.path === first.path && (a.matrix || null) === first.matrix);
      if (same) select(same.id);
      else if (stack.length) take(shapeOf(stack.shift())); else if (!current || !current.replace) close();
    } else if (tool === 'polygon') {
      const p = toPlan(e);
      if (!points.length && (!current || !current.replace)) close();
      const near = (12 * vw) / stage.clientWidth;
      if (points.length > 2 && Math.hypot(p[0] - points[0][0], p[1] - points[0][1]) < near) { closePolygon(); return; }
      const last = points[points.length - 1];
      if (!last || last[0] !== p[0] || last[1] !== p[1]) points.push(p);
      drawPoints();
    }
  });
  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(e.target.tagName);
    if (e.key === 'Escape' && (tool || current)) {
      if (points.length || start) { points = []; start = null; showDraft(null); } else { wanted = null; close(); setTool(null); }
    } else if (points.length && !(typing && e.target.tagName !== 'BUTTON')) {
      if (e.key === 'Enter') { e.preventDefault(); closePolygon(); }
      if (e.key === 'Backspace') { e.preventDefault(); points.pop(); drawPoints(); }
    }
  });

  /* ---------- Ausmessen ---------- */

  const measureBox = $('[data-measure]');
  const lineForm = $('[data-measure-line]');
  const areaForm = $('[data-measure-area]');
  const metres = (a, b) => (Math.hypot(b[0] - a[0], b[1] - a[1]) * data.scale.metersPerUnit).toLocaleString('de-AT', { maximumFractionDigits: 2 });
  function drawStrip(a, b) {
    draft.replaceChildren();
    make('path', { d: `M${a.join(' ')}L${b.join(' ')}`, class: 'open' }, draft);
    help(data.scale.metersPerUnit ? `Laut Plan: ${metres(a, b)} m` : HELP.measure);
  }
  function endStrip(a, b) {
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < (12 * vw) / stage.clientWidth) { draft.replaceChildren(); return; }
    strip = [...a, ...b];
    drawStrip(a, b);
    showMeasure();
    lineForm.elements.value.focus({ preventScroll: true });
  }
  function measureError(text) { const e = $('[data-measure-error]'); e.textContent = text || ''; e.hidden = !text; }
  function drawLines() {
    lines.replaceChildren();
    if (tool !== 'measure') return;
    for (const m of data.scale.measures) if (m.line) make('path', { d: `M${m.line[0]} ${m.line[1]}L${m.line[2]} ${m.line[3]}` }, lines);
  }
  function showMeasure() {
    measureBox.hidden = tool !== 'measure';
    drawLines();
    if (measureBox.hidden) return;
    measureError('');
    const s = data.scale;
    $('[data-measure-state]').textContent = !s.metersPerUnit ? 'Eine einzige bekannte Länge oder Fläche genügt, dann sind alle Räume dieses Plans berechnet.'
      : s.uneven ? 'Die Angaben passen nicht gut zusammen. Entweder ist eine falsch, oder der Plan ist nicht maßstäblich gezeichnet. Gerechnet wird mit dem Mittelwert.'
        : s.measures.length > 1 ? 'Die Angaben passen zusammen. Alle Räume sind berechnet.' : 'Alle Räume sind berechnet. Eine zweite Angabe zeigt, ob der Plan maßstäblich ist.';
    $('[data-measure-state]').classList.toggle('fp-warn', s.uneven);
    $('[data-measures]').replaceChildren(...s.measures.map((m) => {
      const b = html('button', { type: 'button', className: 'linklike small', textContent: 'entfernen' });
      b.setAttribute('aria-label', `${m.text}: entfernen`);
      b.addEventListener('click', () => sendMeasure(`/measures/${m.id}/delete`, {}));
      return html('li', {}, m.text, ' ', ...(m.note ? [html('span', { className: m.bad ? 'fp-warn' : 'muted', textContent: m.note }), ' '] : []), b);
    }));
    lineForm.hidden = !strip;
    areaForm.hidden = !!strip;
    const drawn = [...new Set(data.areas.map((a) => a.location_id))].map(byId).sort((a, b) => a.path.localeCompare(b.path, 'de'));
    const chosen = areaForm.elements.location_id.value;
    areaForm.elements.location_id.replaceChildren(...drawn.map((l) => option(l.id, l.path)));
    if (drawn.some((l) => l.id === chosen)) areaForm.elements.location_id.value = chosen;
  }
  async function sendMeasure(path, values) {
    if (busy) return;
    busy = true;
    let error = 'Nicht gespeichert.';
    try {
      const { status, out } = await post(path, values);
      if (status === 200 && out.areas) { data = { ...out, plan: data.plan }; error = ''; strip = null; draft.replaceChildren(); lineForm.reset(); areaForm.reset(); } else if (status === 422) error = Object.values(out.errors).join(' ');
      else if (status === 401) error = 'Bitte neu anmelden.';
    } catch (err) { error = 'Nicht gespeichert: keine Verbindung.'; }
    busy = false;
    redraw();
    showMeasure();
    measureError(error);
    if (!error) help(HELP.measure);
  }
  lineForm.addEventListener('submit', (e) => { e.preventDefault(); if (strip) sendMeasure('/measures', { x1: strip[0], y1: strip[1], x2: strip[2], y2: strip[3], value: lineForm.elements.value.value }); });
  areaForm.addEventListener('submit', (e) => { e.preventDefault(); sendMeasure('/measures', { location_id: areaForm.elements.location_id.value, value: areaForm.elements.value.value }); });
  $('[data-measure-drop]').addEventListener('click', () => { strip = null; draft.replaceChildren(); showMeasure(); help(HELP.measure); });

  /* ---------- Zugänge erfassen ---------- */

  /** Kleinste eingezeichnete Fläche unter dem Mauszeiger */
  function areaAt(e) {
    const hits = data.areas.filter((a) => {
      const p = areaEls.get(a.id).querySelector('path');
      return p.isPointInFill(new DOMPoint(e.clientX, e.clientY).matrixTransform(p.getScreenCTM().inverse()));
    });
    const size = (a) => { const b = boxOf(areaEls.get(a.id)); return b.width * b.height; };
    return hits.sort((a, b) => size(a) - size(b))[0] || null;
  }
  const help = (text, bad) => { const h = $('[data-help]'); h.textContent = text; h.classList.toggle('bad', !!bad); };
  async function clickDoor(e) {
    const a = areaAt(e);
    if (!a) { help('Hier ist kein Raum eingezeichnet. Bitte zuerst die Räume einzeichnen.', true); return; }
    const id = a.location_id;
    if (tool === 'entry') {
      const [x, y] = toPlan(e);
      const p = nearest({ x, y }, outline(id));
      if (await sendAccess('/links', { location_id: id, x: round(p.x), y: round(p.y) })) help(`Eingang bei „${place(id).name}“ gespeichert. ${HELP.entry}`);
      return;
    }
    if (!doorFrom || doorFrom === id) {
      doorFrom = doorFrom ? null : id;
      markFrom();
      help(doorFrom ? `„${place(id).name}“ gewählt. Jetzt den Raum anklicken, in den man von dort kommt.` : HELP.door);
      return;
    }
    const from = doorFrom;
    doorFrom = null;
    if (await sendAccess('/links', { location_id: from, other_id: id })) help(`„${place(from).name}“ und „${place(id).name}“ verbunden. ${HELP.door}`);
    markFrom();
  }
  const markFrom = () => areaEls.forEach((el) => el.classList.toggle('from', !!doorFrom && el.dataset.place === doorFrom));

  /** Tür im Plan an die richtige Stelle ziehen (nur Darstellung) */
  function dragDoor(g, l) {
    let moved = false;
    g.addEventListener('pointerdown', (e) => { if (tool || e.button !== 0) return; e.preventDefault(); moved = false; g.setPointerCapture(e.pointerId); });
    g.addEventListener('pointermove', (e) => {
      if (!g.hasPointerCapture(e.pointerId)) return;
      moved = true;
      g.setAttribute('transform', g.getAttribute('transform').replace(/translate\([^)]*\)/, `translate(${toPlan(e).join(' ')})`));
    });
    g.addEventListener('pointerup', (e) => { if (g.hasPointerCapture(e.pointerId) && moved) { const [x, y] = toPlan(e); sendAccess(`/links/${l.id}`, { x, y }); } });
  }

  const accessBox = $('[data-access]');
  /** Zugänge des gewählten Raums */
  function showAccess(id) {
    accessBox.hidden = !id;
    if (!id) return;
    accessBox.dataset.place = id;
    const mine = data.access.links.filter((l) => l.a === id || l.b === id);
    const other = (l) => (l.a === id ? l.b : l.a);
    $('[data-access-list]').replaceChildren(...(mine.length ? mine.map((l) => {
      const text = l.b ? place(other(l)).path : 'Eingang (von außen oder vom Gang)';
      const b = html('button', { type: 'button', className: 'linklike small', textContent: 'entfernen' });
      b.setAttribute('aria-label', `${text}: Zugang entfernen`);
      b.addEventListener('click', () => sendAccess(`/links/${l.id}/delete`, {}));
      return html('li', {}, text, ' ', b);
    }) : [html('li', { className: 'small muted', textContent: 'Noch keine erfasst.' })]));
    const joined = new Set(mine.map(other));
    const select = $('[data-access-add]');
    select.replaceChildren(option('', 'Zugang hinzufügen …'), ...(mine.some((l) => !l.b) ? [] : [option('entry', 'Eingang (von außen oder vom Gang)')]),
      ...data.access.places.filter((p) => p.active && p.id !== id && p.id !== data.home && !joined.has(p.id)).map((p) => option(p.id, p.path)));
    $('[data-passage]').checked = data.access.passages.includes(id);
    $('[data-noway]').hidden = !data.access.noWay.includes(id);
  }
  $('[data-access-add]').addEventListener('change', (e) => { if (e.target.value) sendAccess('/links', { location_id: accessBox.dataset.place, other_id: e.target.value === 'entry' ? null : e.target.value }); });
  $('[data-passage]').addEventListener('change', (e) => sendAccess('/passages', { location_id: accessBox.dataset.place, passage: e.target.checked ? '1' : '0' }));

  /** Speichern, ohne die Auswahl zu verlieren → true, wenn es geklappt hat */
  async function sendAccess(path, values) {
    if (busy) return false;
    busy = true;
    let error = '';
    try {
      const { status, out } = await post(path, values);
      if (status === 200 && out.areas) data = { ...out, plan: data.plan };
      else error = status === 422 ? Object.values(out.errors).join(' ') : status === 401 ? 'Bitte neu anmelden.' : 'Nicht gespeichert.';
    } catch (err) { error = 'Nicht gespeichert: keine Verbindung.'; }
    busy = false;
    redraw();
    if (!accessBox.hidden) showAccess(accessBox.dataset.place);
    if (error) help(error, true); else help(tool ? HELP[tool] : 'Gespeichert.');
    return !error;
  }

  /* ---------- Zuordnen ---------- */

  const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  const option = (value, text) => html('option', { value, textContent: text });
  const label = (l) => `${'\u2003'.repeat(Math.max(0, l.depth - 1))}${l.name} (${l.type})`;

  function fillSelects(allowNew) {
    const marked = new Set(data.areas.map((a) => a.location_id));
    const group = (text, list) => { const g = html('optgroup', { label: text }); g.append(...list.map((l) => option(l.id, label(l)))); return list.length ? [g] : []; };
    const others = data.locations.filter((l) => l.id !== data.home);
    field('location_id').replaceChildren(...(allowNew ? [option('new', '+ Neuer Ort')] : []),
      ...group('Noch nicht eingezeichnet', others.filter((l) => !marked.has(l.id))), ...group('Schon eingezeichnet', others.filter((l) => marked.has(l.id))));
    const parent = field('new_parent_id').value;
    field('new_parent_id').replaceChildren(...data.locations.filter((l) => l.active).map((l) => option(l.id, l.id === data.home ? l.name : label(l))));
    field('new_parent_id').value = parent && byId(parent) ? parent : data.home;
  }

  let lastType = null;
  function defaultType() {
    const select = field('new_type_id');
    const room = [...select.options].find((o) => o.dataset.key === 'room');
    return lastType || (room || select.options[select.options.length - 1] || {}).value || '';
  }

  const fail = (text) => { const e = $('[data-error]'); e.textContent = text || ''; e.hidden = !text; };
  const toggleNew = () => { $('[data-new]').hidden = field('location_id').value !== 'new'; };
  field('location_id').addEventListener('change', toggleNew);

  /** Eine Form ist gewählt oder gezeichnet */
  function take(shape) {
    if (current && current.replace) { showDraft(shape); send(`/areas/${current.id}`, shape); return; }
    selected = null;
    current = shape;
    showAccess(null);
    drawAreas();
    fillSelects(true);
    const s = suggest(shape);
    const marked = new Set(data.areas.map((a) => a.location_id));
    const match = s.all.map((t) => data.locations.find((l) => l.id !== data.home && !marked.has(l.id) && norm(l.name) === norm(t)));
    // Beschriftung in der Fläche zählt; daneben stehende nur, wenn innen nichts steht
    const hit = s.name ? match[0] : match.find(Boolean);
    field('location_id').value = wanted || (hit ? hit.id : 'new');
    field('new_name').value = s.name;
    field('new_capacity').value = '';
    field('new_type_id').value = defaultType();
    const chips = $('[data-suggest]');
    const offer = s.all.filter((t) => t !== s.name);
    chips.hidden = !offer.length;
    chips.replaceChildren('Im Plan daneben: ', ...offer.map((t) => { const b = html('button', { type: 'button', className: 'chip', textContent: t }); b.addEventListener('click', () => { field('new_name').value = t; }); return b; }));
    $('[data-assign-title]').textContent = 'Neue Fläche';
    $('[data-existing]').hidden = true;
    $('[data-bigger]').hidden = tool !== 'pick' || !stack.length;
    fail('');
    form.hidden = false;
    toggleNew();
    showDraft(shape);
    if (field('location_id').value === 'new') field('new_name').focus({ preventScroll: true });
  }
  $('[data-bigger] button').addEventListener('click', () => { if (stack.length) take(shapeOf(stack.shift())); });

  function openExisting(id) {
    const a = data.areas.find((x) => x.id === id);
    wanted = null;
    setTool(null);
    selected = id;
    current = { id };
    fillSelects(false);
    field('location_id').value = a.location_id;
    $('[data-assign-title]').textContent = byId(a.location_id).name;
    $('[data-existing]').hidden = false;
    $('[data-bigger]').hidden = true;
    fail('');
    form.hidden = false;
    toggleNew();
    showAccess(a.location_id);
  }

  function close() {
    showAccess(null);
    current = null;
    stack = [];
    form.hidden = true;
    draft.replaceChildren();
    if (selected) { selected = null; redraw(); }
  }
  $('[data-cancel]').addEventListener('click', () => { wanted = null; close(); setTool(tool); });
  $('[data-reshape]').addEventListener('click', () => { current.replace = true; const { name } = byId(field('location_id').value) || {}; setTool(firstTool); $('[data-help]').textContent = `Neue Form für „${name}“: ${HELP[tool]}`; });
  $('[data-remove]').addEventListener('click', () => send(`/areas/${current.id}/delete`, {}));

  async function post(path, values) {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(values)) if (v != null) body.set(k, v);
    const res = await fetch(url + path, { method: 'POST', body, headers: { Accept: 'application/json' } });
    return { status: res.status, out: await res.json().catch(() => ({})) };
  }

  async function send(path, values) {
    if (busy) return;
    busy = true;
    fail('');
    try {
      const { status, out } = await post(path, values);
      if (status === 422) { fail(Object.values(out.errors).join(' ')); return; }
      if (status === 401) { fail('Bitte neu anmelden.'); return; }
      if (status !== 200 || !out.areas) { fail('Nicht gespeichert.'); return; }
      const keep = tool;
      const replaced = current && current.replace;
      data = { ...out, plan: data.plan };
      wanted = null;
      selected = null;
      close();
      redraw();
      setTool(replaced ? null : keep);
    } catch (err) {
      fail('Nicht gespeichert: keine Verbindung.');
    } finally {
      busy = false;
    }
  }
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = { location_id: field('location_id').value };
    if (v.location_id === 'new') {
      for (const n of ['new_name', 'new_type_id', 'new_parent_id', 'new_capacity']) v[n] = field(n).value;
      lastType = v.new_type_id;
    }
    if (current.id) send(`/areas/${current.id}`, v); else send('/areas', { ...v, path: current.path, matrix: current.matrix });
  });

  redraw();
  setTool(null);
  loadImage().then(() => setTool(data.areas.length ? null : firstTool)).catch(() => { $('[data-help]').textContent = 'Der Plan konnte nicht geladen werden.'; });
})();
