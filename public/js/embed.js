// Einbett-Modus (Widget im Rahmen auf einer fremden Seite): Höhe melden, Links und Formulare im Widget halten.
// Meldungsformat v1: { ns: 'vb-widget', v: 1, id, type, data } (siehe src/modules/widgets/widget-host.js)
(() => {
  let cfg;
  try { cfg = JSON.parse(document.body.dataset.embed || 'null'); } catch (e) { return; }
  if (!cfg) return;
  const framed = window.parent !== window;
  const send = (type, data = {}) => { if (framed) window.parent.postMessage({ ns: 'vb-widget', v: 1, id: cfg.id, type, data }, '*'); };
  const params = new URLSearchParams(cfg.params);
  const LIST = '/veranstaltungen';
  const store = `vb-list-${cfg.id}`;
  const remember = (k, v) => { try { sessionStorage.setItem(k, v); } catch (e) { /* gesperrt */ } };
  const recall = (k) => { try { return sessionStorage.getItem(k); } catch (e) { return null; } };

  // Filter der Liste merken, damit „zurück zur Liste“ wieder dort landet
  if (location.pathname === LIST) remember(store, location.search);

  const withParams = (u) => { params.forEach((v, k) => u.searchParams.set(k, v)); return u; };
  const internal = (u) => u.origin === location.origin && !/^\/(admin|api|static|files)(\/|$)/.test(u.pathname);

  document.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href');
    if (!href || href.startsWith('#') || /^(mailto|tel|javascript):/i.test(href) || a.hasAttribute('data-widget-leave')) return;
    const u = new URL(href, location.href);
    if (!internal(u) || a.target === '_blank' || a.hasAttribute('download')) { a.target = '_blank'; a.rel = 'noopener'; return; }
    if (u.pathname === LIST) {
      // Widget für eine Veranstaltung oder ein Buchungsformular: keine Liste
      if (cfg.scope !== 'list') { (a.closest('.crumb') || a).hidden = true; return; }
      const saved = recall(store);
      if (saved != null) { const s = new URLSearchParams(saved); s.forEach((v, k) => u.searchParams.set(k, v)); }
    }
    a.href = withParams(u).toString();
  });

  document.querySelectorAll('form').forEach((f) => {
    const u = new URL(f.getAttribute('action') || location.href, location.href);
    if (!internal(u)) { f.target = '_top'; return; }
    if ((f.getAttribute('method') || 'get').toLowerCase() === 'get') {
      // GET-Formulare ersetzen die Abfrage der Adresse: Werte als versteckte Felder mitgeben
      params.forEach((v, k) => { if (!f.elements[k]) { const i = document.createElement('input'); i.type = 'hidden'; i.name = k; i.value = v; f.append(i); } });
    } else f.setAttribute('action', withParams(u).toString());
  });

  // Höhe melden, sobald sie sich ändert
  let last = 0;
  const report = () => {
    const h = Math.ceil(document.body.getBoundingClientRect().height);
    if (h && h !== last) { last = h; send('height', { height: h }); }
  };
  if (window.ResizeObserver) new ResizeObserver(report).observe(document.body);
  window.addEventListener('load', report);
  document.querySelectorAll('img').forEach((img) => img.addEventListener('load', report));
  report();

  send('ready', {});
  send('page', { path: location.pathname, title: document.title });

  const booked = document.querySelector('[data-widget-booked]');
  if (booked) send('booked', { number: booked.dataset.widgetBooked, status: booked.dataset.status });

  // Zahlung o. Ä.: ganze Seite verlassen (Knopf bleibt, falls die fremde Seite ohne Einbau-Skript arbeitet)
  const leave = document.querySelector('[data-widget-leave]');
  if (leave) send('navigate-top', { url: leave.href });
})();
