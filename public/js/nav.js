// Seitenleiste auf schmalen Bildschirmen: per „Menü“ auf- und zuklappen.
// Ohne Skript bleibt das Menü dort einfach offen.
(function () {
  'use strict';
  var btn = document.querySelector('[data-navtoggle]');
  if (!btn) return;
  var body = document.body;
  body.classList.add('js-nav');
  btn.addEventListener('click', function () {
    var open = body.classList.toggle('nav-open');
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
})();
