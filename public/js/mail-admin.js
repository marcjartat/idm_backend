// Verwaltung › Mailversand: Felder der gewählten Versandart (SMTP, Microsoft 365), Vorlagen bekannter Anbieter, Hinweis bei unverschlüsselt
(function () {
  'use strict';
  var form = document.querySelector('[data-mail-form]');
  if (!form) return;
  var presets = [];
  try { presets = JSON.parse(form.getAttribute('data-presets') || '[]'); } catch (e) { /* ohne Vorlagen */ }
  var smtp = form.querySelector('[data-smtp]');
  var graph = form.querySelector('[data-graph]');
  var transport = form.elements.transport;
  var security = form.elements.smtp_security;
  var none = form.querySelector('[data-security-none]');
  var pick = form.querySelector('[data-preset]');
  var hint = form.querySelector('[data-preset-hint]');
  var hintDefault = hint ? hint.textContent : '';

  function sync() {
    smtp.hidden = transport.value !== 'smtp';
    graph.hidden = transport.value !== 'graph';
    none.hidden = security.value !== 'none' || smtp.hidden;
  }
  transport.addEventListener('change', sync);
  security.addEventListener('change', sync);

  // Passende Vorlage vorauswählen, wenn der Server schon eingetragen ist
  presets.forEach(function (p) { if (p.host === form.elements.smtp_host.value.trim()) pick.value = p.key; });
  pick.addEventListener('change', function () {
    var p = presets.filter(function (x) { return x.key === pick.value; })[0];
    if (hint) hint.textContent = p && p.hint ? p.hint : hintDefault;
    if (!p) return;
    form.elements.smtp_host.value = p.host;
    form.elements.smtp_port.value = p.port;
    security.value = p.security;
    if (p.user && !form.elements.smtp_user.value) form.elements.smtp_user.value = p.user;
    sync();
  });
  sync();
})();
