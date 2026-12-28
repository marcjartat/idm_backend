// Orte in der Liste verschieben: Zeile auf eine andere ziehen. Angehakte Orte wandern gemeinsam. Geprüft wird auf dem Server.
(() => {
  const form = document.querySelector('[data-move]');
  const table = document.querySelector('table.tree');
  const rootZone = document.querySelector('[data-move-root]');
  if (!form || !table) return;
  const rows = [...table.querySelectorAll('tr[data-id]')];
  const byId = new Map(rows.map((r) => [r.dataset.id, r]));
  const box = (r) => r.querySelector('input[name=ids]');
  let moving = null; // gezogene Zeilen

  const inside = (row, set) => { for (let r = row; r; r = byId.get(r.dataset.parent)) if (set.has(r)) return true; return false; };

  function mark() {
    const set = new Set(moving);
    // Unterorte eines gezogenen Orts wandern mit und zählen nicht eigens
    const tops = moving.filter((r) => !byId.get(r.dataset.parent) || !inside(byId.get(r.dataset.parent), set));
    for (const r of rows) {
      const own = inside(r, set);
      r.classList.toggle('moving', own);
      r.classList.toggle('drop-ok', !own && 'target' in r.dataset && tops.some((t) => t.dataset.parent !== r.dataset.id));
    }
    rootZone.hidden = tops.some((t) => 'needsParent' in t.dataset) || tops.every((t) => !t.dataset.parent);
  }
  function over(el) {
    table.querySelectorAll('.drop-over').forEach((r) => r.classList.remove('drop-over'));
    rootZone.classList.toggle('drop-over', el === rootZone);
    if (el && el !== rootZone) el.classList.add('drop-over');
  }
  function end() {
    moving = null;
    over(null);
    rootZone.hidden = true;
    rows.forEach((r) => r.classList.remove('moving', 'drop-ok'));
  }
  function drop(parent) {
    const ids = new Set(moving.map((r) => r.dataset.id));
    rows.forEach((r) => { box(r).checked = ids.has(r.dataset.id); });
    form.elements.parent.value = parent;
    end();
    form.requestSubmit();
  }

  for (const row of rows) {
    row.draggable = true;
    row.querySelectorAll('a').forEach((a) => { a.draggable = false; });
    row.addEventListener('dragstart', (e) => {
      moving = box(row).checked ? rows.filter((r) => box(r).checked) : [row];
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', row.dataset.name);
      if (moving.length > 1) {
        const badge = document.createElement('div');
        badge.className = 'move-badge';
        badge.textContent = `${moving.length} Orte`;
        document.body.append(badge);
        e.dataTransfer.setDragImage(badge, -10, -10);
        setTimeout(() => badge.remove());
      }
      setTimeout(() => moving && mark()); // erst nach dem Bild, sonst zeigt es schon die Markierung
    });
    row.addEventListener('dragend', end);
    row.addEventListener('dragover', (e) => {
      if (!moving) return;
      if (!row.classList.contains('drop-ok')) { over(null); return; }
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      over(row);
    });
    row.addEventListener('drop', (e) => { if (!moving || !row.classList.contains('drop-ok')) return; e.preventDefault(); drop(row.dataset.id); });
  }
  table.addEventListener('dragleave', (e) => { if (!table.contains(e.relatedTarget)) over(null); });
  rootZone.addEventListener('dragover', (e) => { if (moving) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; over(rootZone); } });
  rootZone.addEventListener('drop', (e) => { if (moving) { e.preventDefault(); drop('root'); } });

  // Nach dem Neuladen an derselben Stelle weiterarbeiten
  const KEY = 'locations:scroll';
  document.querySelectorAll('form[action="/admin/locations/move"]').forEach((f) => f.addEventListener('submit', () => { try { sessionStorage.setItem(KEY, String(scrollY)); } catch (e) { /* egal */ } }));
  try { const y = sessionStorage.getItem(KEY); if (y !== null) { sessionStorage.removeItem(KEY); scrollTo(0, Number(y)); } } catch (e) { /* egal */ }
  const moved = new URLSearchParams(location.search).get('moved');
  if (moved) moved.split(',').forEach((id) => byId.get(id) && byId.get(id).classList.add('just-moved'));
})();
