// Verwaltung › Widgets: Live-Vorschau eines Erscheinungsbilds und Einbaucode zusammenstellen.
(() => {
  const frame = document.querySelector('[data-preview]');
  if (!frame) return;
  const PREVIEW_ID = 'preview';

  // Höhe der Vorschau aus den Meldungen des Widgets (wie das Einbau-Skript, aber hier von der eigenen Adresse)
  window.addEventListener('message', (e) => {
    const m = e.data;
    if (e.origin !== location.origin || e.source !== frame.contentWindow || !m || m.ns !== 'vb-widget' || m.v !== 1 || m.id !== PREVIEW_ID) return;
    if (m.type === 'height' && m.data && m.data.height > 0) frame.style.height = `${Math.ceil(m.data.height)}px`;
  });

  const b64 = (obj) => btoa(unescape(encodeURIComponent(JSON.stringify(obj)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  let timer;
  const later = (fn) => { clearTimeout(timer); timer = setTimeout(fn, 300); };

  /* ---------- Erscheinungsbild ---------- */
  const themeForm = document.querySelector('[data-theme-form]');
  if (themeForm) {
    const page = document.querySelector('[data-preview-page]');
    const font = themeForm.querySelector('[data-font]');
    const custom = themeForm.querySelector('[data-font-custom]');
    const settings = () => {
      const f = themeForm.elements;
      return {
        accent: f.accent.value, text: f.text.value, background: f.background.value, transparent: f.transparent.checked,
        font: f.font.value, font_custom: f.font_custom.value, size: f.size.value, radius: f.radius.value, density: f.density.value,
        scheme: f.scheme.value, list: f.list.value, images: f.images.checked, heading: f.heading.checked, intro: f.intro.checked,
      };
    };
    const show = () => {
      const [path, scope] = (page ? page.value : '/veranstaltungen|list').split('|');
      const q = new URLSearchParams({ embed: frame.dataset.key || 'standard', wid: PREVIEW_ID, ws: scope, wpreview: b64(settings()) });
      frame.src = `${path}?${q}`;
    };
    themeForm.addEventListener('input', () => { if (custom) custom.hidden = font.value !== 'custom'; later(show); });
    themeForm.addEventListener('change', () => later(show));
    if (page) page.addEventListener('change', show);
    show();
  }

  /* ---------- Einbaucode ---------- */
  const form = document.querySelector('[data-embed-form]');
  if (form) {
    const origin = form.dataset.origin;
    const f = form.elements;
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    const state = () => {
      const view = f.view.value;
      const cats = f.category ? [...f.category.selectedOptions].map((o) => o.value).join(',') : '';
      return { theme: f.theme.value, view, event: f.event ? f.event.value : '', occurrence: f.occurrence ? f.occurrence.value : '', category: view === 'list' ? cats : '', lang: f.lang && f.lang.value !== 'de' ? f.lang.value : '', height: Math.max(100, Number(f.min_height.value) || 600) };
    };
    const pathOf = (s) => (s.view === 'event' && s.event ? `/veranstaltungen/${encodeURIComponent(s.event)}`
      : s.view === 'booking' && s.occurrence ? `/buchen/${encodeURIComponent(s.occurrence)}` : '/veranstaltungen');
    const scopeOf = (s) => (s.view === 'event' && s.event ? 'event' : s.view === 'booking' && s.occurrence ? 'booking' : 'list');
    const attrs = (s) => {
      const a = [`data-theme="${esc(s.theme)}"`, `data-view="${scopeOf(s)}"`];
      if (scopeOf(s) === 'event') a.push(`data-event="${esc(s.event)}"`);
      if (scopeOf(s) === 'booking') a.push(`data-occurrence="${esc(s.occurrence)}"`);
      if (s.category) a.push(`data-category="${esc(s.category)}"`);
      if (s.lang) a.push(`data-lang="${esc(s.lang)}"`);
      a.push(`data-min-height="${s.height}"`);
      return a.join(' ');
    };
    const update = () => {
      const s = state();
      form.querySelectorAll('[data-for]').forEach((el) => { el.hidden = el.dataset.for !== s.view; });
      const q = new URLSearchParams({ embed: s.theme, wid: 'x', ws: scopeOf(s) });
      if (s.category) q.set('category', s.category);
      if (s.lang) q.set('lang', s.lang);
      document.querySelector('[data-code="hosted"]').value = `<script src="${origin}/widget.js" ${attrs(s)}></script>`;
      document.querySelector('[data-code="self"]').value = `<script src="/PFAD/veranstaltungen-widget.js" ${attrs(s)}></script>`;
      document.querySelector('[data-code="iframe"]').value = `<iframe src="${esc(origin + pathOf(s) + '?' + q)}" title="Veranstaltungen" style="display:block;width:100%;height:${s.height}px;border:0"></iframe>`;
      const pq = new URLSearchParams({ embed: s.theme, wid: PREVIEW_ID, ws: scopeOf(s) });
      if (s.category) pq.set('category', s.category);
      if (s.lang) pq.set('lang', s.lang);
      frame.style.height = `${s.height}px`;
      frame.src = `${pathOf(s)}?${pq}`;
    };
    form.addEventListener('change', update);
    form.addEventListener('input', () => later(update));
    document.querySelectorAll('[data-copy]').forEach((btn) => btn.addEventListener('click', async () => {
      const box = document.querySelector(`[data-code="${btn.dataset.copy}"]`);
      try { await navigator.clipboard.writeText(box.value); } catch (e) { box.select(); document.execCommand('copy'); }
      const old = btn.textContent; btn.textContent = 'Kopiert'; setTimeout(() => { btn.textContent = old; }, 1500);
    }));
    update();
  }
})();
