// Nur ansehen: Formulare und „Neu“-Links der Verwaltung sperren, wo die Person nicht ändern darf.
// Die Liste der erlaubten Pfade kommt vom Server (body data-write); geprüft wird zusätzlich immer auf dem Server.
(() => {
  let allowed;
  try { allowed = JSON.parse(document.body.dataset.write || 'null'); } catch (e) { return; }
  if (!Array.isArray(allowed)) return;

  const canWrite = (path) => !path.startsWith('/admin') || allowed.some((p) => path === p || path.startsWith(`${p}/`));
  const pathOf = (url) => { try { return new URL(url, location.href).pathname; } catch (e) { return ''; } };
  const hide = (el) => { el.hidden = true; el.style.display = 'none'; };
  let locked = 0;

  document.querySelectorAll('form').forEach((form) => {
    if ((form.getAttribute('method') || 'get').toLowerCase() !== 'post') return;
    if (canWrite(pathOf(form.getAttribute('action') || location.pathname))) return;
    locked += 1;
    // Formular nur aus Knöpfen (Aktionen wie Bestätigen, Senden): ganz weg
    const visible = [...form.elements].filter((el) => !['hidden', 'submit', 'button', 'reset'].includes(el.type) && el.tagName !== 'BUTTON' && !el.closest('.check'));
    if (!visible.length) { hide(form); return; }
    // Formular mit Inhalt: lesbar lassen, aber nichts änderbar
    form.classList.add('ro-form');
    [...form.elements].forEach((el) => { el.disabled = true; });
    form.querySelectorAll('button, [type=submit], [type=button], [data-remove], [data-add]').forEach(hide);
    // Texteditor baut sich evtl. erst später auf
    const lockEditors = () => {
      form.querySelectorAll('[contenteditable]').forEach((el) => el.setAttribute('contenteditable', 'false'));
      form.querySelectorAll('.wysi-toolbar, button').forEach(hide);
    };
    lockEditors();
    window.addEventListener('load', () => setTimeout(lockEditors, 0));
    form.addEventListener('submit', (e) => e.preventDefault());
  });

  // Links zum Anlegen oder Kopieren
  document.querySelectorAll('main a[href]').forEach((a) => {
    const p = pathOf(a.getAttribute('href'));
    if (/\/(new|neu|duplicate|duplizieren|kopieren)$/.test(p) && !canWrite(p)) hide(a);
  });

  if (locked && !canWrite(location.pathname)) {
    const note = document.createElement('p');
    note.className = 'notice ro-note';
    note.textContent = 'Nur ansehen: Ändern ist für Sie in diesem Bereich nicht freigeschaltet.';
    const main = document.querySelector('main');
    const head = main && main.querySelector('.pagehead');
    if (head) head.after(note); else if (main) main.prepend(note);
  }
})();
