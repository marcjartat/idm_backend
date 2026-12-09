/* Sprach-Reiter (partials/langtabs): zeigt je Sprache ihren Bereich; ein Bereich mit Fehlern öffnet sich zuerst. */
(function () {
  function setup(wrap) {
    var tabs = wrap.querySelectorAll('.langtabs [data-lang]');
    if (!tabs.length) return;
    var panels = wrap.querySelectorAll('.langpanel');
    wrap.classList.add('js-langtabs');
    function show(lang) {
      tabs.forEach(function (t) { t.setAttribute('aria-selected', t.getAttribute('data-lang') === lang ? 'true' : 'false'); });
      panels.forEach(function (p) { p.hidden = p.getAttribute('data-panel') !== lang; });
    }
    tabs.forEach(function (t) { t.addEventListener('click', function () { show(t.getAttribute('data-lang')); }); });
    var withError = Array.prototype.find.call(panels, function (p) { return p.querySelector('.err'); });
    show(withError ? withError.getAttribute('data-panel') : 'de');
  }
  function init() { document.querySelectorAll('[data-langtabs]').forEach(setup); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
