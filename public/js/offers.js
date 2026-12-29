// Zusätze an Veranstaltung, Termin oder Raum: Zeilen hinzufügen und entfernen
(function () {
  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('[data-offers]').forEach(function (box) {
      var rows = box.querySelector('[data-of-rows]');
      var next = 0;
      rows.querySelectorAll('select[name$="_product"]').forEach(function (el) { next = Math.max(next, Number(/^of(\d+)_/.exec(el.name)[1]) + 1); });
      rows.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-of-remove]');
        if (btn) btn.closest('[data-of-row]').remove();
      });
      box.querySelector('[data-of-add]').addEventListener('click', function () {
        rows.insertAdjacentHTML('beforeend', box.querySelector('template').innerHTML.replace(/__i__/g, String(next++)));
        rows.lastElementChild.querySelector('select').focus();
      });
    });
  });
})();
