// Preisabschnitt im Formular: Zeilen hinzufügen und entfernen, Preisart und eigene Preise umschalten.
(function () {
  function setup(box) {
    if (box.dataset.ready) return;
    box.dataset.ready = '1';
    var own = box.querySelector('[data-pr-own]');
    var editor = box.querySelector('[data-pr-editor]');
    var mode = box.querySelector('[data-pr-mode]');
    var list = box.querySelector('[data-pr-list]');
    var rows = box.querySelector('[data-pr-rows]');
    var tpl = box.querySelector('[data-pr-template]');

    function update() {
      if (own) editor.hidden = !own.checked;
      list.hidden = mode.value !== 'prices';
    }
    if (own) own.addEventListener('change', update);
    mode.addEventListener('change', update);

    var next = 0;
    rows.querySelectorAll('input[name$="_id"]').forEach(function (el) {
      var m = /^pr(\d+)_id$/.exec(el.name);
      if (m) next = Math.max(next, Number(m[1]) + 1);
    });

    rows.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-pr-remove]');
      if (btn) btn.closest('[data-pr-row]').remove();
    });

    box.querySelector('[data-pr-add]').addEventListener('click', function () {
      rows.insertAdjacentHTML('beforeend', tpl.innerHTML.replace(/__i__/g, String(next++)));
      var input = rows.lastElementChild.querySelector('input[name$="_amount"]');
      if (input) input.focus();
    });
    update();
  }

  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('[data-pricing]').forEach(setup);
  });
})();
