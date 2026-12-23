// Merkzettel: speichert kurz nach der letzten Eingabe von selbst. Änderungen aus anderen Tabs kommen beim Zurückkehren dazu.
(() => {
  const box = document.querySelector('[data-note]');
  if (!box) return;
  const field = box.querySelector('textarea');
  const state = box.querySelector('[data-note-state]');
  const url = box.dataset.note;
  let saved = field.value;
  let timer = null;
  let busy = false;
  let failed = false;

  const dirty = () => field.value !== saved;
  const show = (text, bad) => { state.textContent = text; state.classList.toggle('bad', !!bad); };
  const later = (ms) => { clearTimeout(timer); timer = setTimeout(save, ms); };

  async function save() {
    clearTimeout(timer);
    if (busy || !dirty()) return;
    busy = true;
    const value = field.value;
    show('speichert …');
    try {
      const res = await fetch(url, { method: 'POST', body: new URLSearchParams({ note: value }) });
      if (res.status === 401) throw new Error('Nicht gespeichert: bitte neu anmelden');
      if (!res.ok) throw new Error('Nicht gespeichert');
      saved = value;
      failed = false;
      show('gespeichert');
    } catch (err) {
      failed = true;
      show(err.message.startsWith('Nicht') ? err.message : 'Nicht gespeichert: keine Verbindung', true);
    }
    busy = false;
    if (dirty()) later(failed ? 10000 : 600);
  }

  async function refresh() {
    if (busy || dirty()) return;
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (!res.ok || res.redirected) return;
      const { note } = await res.json();
      if (busy || dirty() || note === field.value) return;
      field.value = note;
      saved = field.value;
    } catch (err) { /* nächstes Mal */ }
  }

  field.addEventListener('input', () => { if (!failed) show(''); later(600); });
  field.addEventListener('blur', save);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
  window.addEventListener('pageshow', (e) => { if (e.persisted) refresh(); });
  // Seite wird verlassen, bevor gespeichert ist: abschicken und der nächsten Seite in diesem Tab mitgeben,
  // denn sie kann schon mit dem alten Stand geladen sein. Der Schlüssel enthält die Person (Abmelden, andere Anmeldung).
  const key = `note:${box.dataset.user}`;
  window.addEventListener('pagehide', () => {
    if (!dirty()) return;
    try { sessionStorage.setItem(key, field.value); } catch (err) { /* dann nur abschicken */ }
    navigator.sendBeacon(url, new URLSearchParams({ note: field.value }));
  });
  try {
    const pending = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    if (pending !== null && pending !== field.value) { field.value = pending; save(); }
  } catch (err) { /* ohne Speicher */ }
  window.addEventListener('beforeunload', (e) => { if (failed && dirty()) e.preventDefault(); });
})();
