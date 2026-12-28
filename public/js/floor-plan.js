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
  const draft = make('g', { class: 'fp-draft' }, overlay);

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
        wrap.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(a.id); } });
        wrap.addEventListener('click', () => { if (!tool) select(a.id); });
      }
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
  window.addEventListener('resize', drawNames);
  const boxOf = (el) => el.getBBox();

  function listItem(l, onClick, extra) {
    const b = html('button', { type: 'button', className: 'linklike', textContent: l.path });
    b.addEventListener('click', onClick);
    return html('li', {}, b, ' ', html('span', { className: 'muted small', textContent: [l.type, l.active ? '' : 'deaktiviert', extra].filter(Boolean).join(' · ') }));
  }

  function drawLists() {
    const items = data.areas.map((a) => ({ a, l: byId(a.location_id) })).sort((x, y) => x.l.path.localeCompare(y.l.path, 'de'));
    $('[data-list]').replaceChildren(...items.map(({ a, l }) => {
      const li = listItem(l, () => select(a.id, true), l.capacity ? `${l.capacity} Plätze` : '');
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
    if (reveal && areaEls.get(id)) areaEls.get(id).scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function showDetail() {
    const a = data.areas.find((x) => x.id === selected);
    if (!a) return;
    const l = byId(a.location_id);
    $('[data-detail]').replaceChildren(
      html('h2', { textContent: l.name }),
      html('p', { className: 'small' }, [l.type, l.capacity && `${l.capacity} Plätze`, l.active ? '' : 'deaktiviert'].filter(Boolean).join(' · '),
        html('br'), html('a', { href: `/admin/locations/${l.id}`, textContent: 'Ort öffnen' }),
        ...(l.plan ? [' · ', html('a', { href: `/admin/floor-plans/${l.plan.id}`, textContent: 'Plan öffnen' })] : [])));
  }

  const redraw = () => { drawAreas(); drawLists(); };

  if (!editing) {
    loadImage().catch(() => {});
    redraw();
    return;
  }

  /* ========== Editor ========== */

  const form = $('[data-assign]');
  const field = (n) => form.elements[n];
  const firstTool = data.plan.svg ? 'pick' : 'rect';
  let tool = null;
  let wanted = null; // Ort, der als Nächstes eingezeichnet wird
  let current = null; // { path, matrix, id?, replace? }: im Formular offen
  let stack = []; // Formen unter dem Mauszeiger, kleinste zuerst
  let points = []; // Vieleck
  let start = null; // Rechteck
  let busy = false;

  const HELP = {
    pick: 'Auf eine Form im Plan klicken. Liegt etwas darüber, lässt sich danach die nächstgrößere Form wählen.',
    rect: 'Mit gedrückter Maustaste ein Rechteck aufziehen.',
    polygon: 'Ecken nacheinander anklicken. Fertig: ersten Punkt oder Eingabetaste. Rücktaste: ein Punkt zurück. Esc: abbrechen.',
  };
  function setTool(t) {
    tool = t;
    points = []; start = null;
    draft.replaceChildren();
    root.querySelectorAll('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === tool)));
    overlay.classList.toggle('drawing', !!tool);
    const who = wanted ? `„${byId(wanted).name}“ einzeichnen: ` : '';
    $('[data-help]').textContent = tool ? who + HELP[tool] : 'Eine Fläche anklicken, um sie zu ändern, oder oben ein Werkzeug wählen.';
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
    if (e.button !== 0 || tool !== 'rect') return;
    e.preventDefault();
    if (!current || !current.replace) close();
    start = toPlan(e);
    overlay.setPointerCapture(e.pointerId);
  });
  overlay.addEventListener('pointermove', (e) => {
    if (tool === 'rect' && start) showDraft({ path: rectPath(start, toPlan(e)) });
    else if (tool === 'polygon' && points.length) drawPoints(toPlan(e));
    else if (tool === 'pick' && (!current || current.replace) && planSvg) { const el = shapesAt(e)[0]; showDraft(el ? shapeOf(el) : null); }
  });
  overlay.addEventListener('pointerleave', () => { if (tool === 'pick' && (!current || current.replace)) showDraft(null); });
  overlay.addEventListener('pointercancel', () => { start = null; showDraft(null); });
  overlay.addEventListener('pointerup', (e) => {
    if (tool !== 'rect' || !start) return;
    const a = start; const b = toPlan(e);
    start = null;
    const min = (6 * vw) / stage.clientWidth;
    if (Math.abs(a[0] - b[0]) < min || Math.abs(a[1] - b[1]) < min) { showDraft(null); return; }
    take({ path: rectPath(a, b), matrix: null });
  });
  overlay.addEventListener('click', (e) => {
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
  }

  function close() {
    current = null;
    stack = [];
    form.hidden = true;
    draft.replaceChildren();
    if (selected) { selected = null; redraw(); }
  }
  $('[data-cancel]').addEventListener('click', () => { wanted = null; close(); setTool(tool); });
  $('[data-reshape]').addEventListener('click', () => { current.replace = true; const { name } = byId(field('location_id').value) || {}; setTool(firstTool); $('[data-help]').textContent = `Neue Form für „${name}“: ${HELP[tool]}`; });
  $('[data-remove]').addEventListener('click', () => send(`/areas/${current.id}/delete`, {}));

  async function send(path, values) {
    if (busy) return;
    busy = true;
    fail('');
    try {
      const body = new URLSearchParams();
      for (const [k, v] of Object.entries(values)) if (v != null) body.set(k, v);
      const res = await fetch(url + path, { method: 'POST', body, headers: { Accept: 'application/json' } });
      const out = await res.json().catch(() => ({}));
      if (res.status === 422) { fail(Object.values(out.errors).join(' ')); return; }
      if (res.status === 401) { fail('Bitte neu anmelden.'); return; }
      if (!res.ok || !out.areas) { fail('Nicht gespeichert.'); return; }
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
