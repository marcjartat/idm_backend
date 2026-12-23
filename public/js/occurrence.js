// Terminformular: Tage hinzufügen und entfernen, Zeitfelder je Modus, eigener Ort je Tag,
// Folgetage automatisch füllen.
(function () {
  function setupRow(row) {
    var mode = row.querySelector('[data-mode]');
    var own = row.querySelector('[data-own]');
    var ownLocs = row.querySelector('[data-own-locations]');
    var hint = row.querySelector('[data-overnight]');
    var times = row.querySelectorAll('input[type=time]');
    var date = row.querySelector('[data-date]');
    function update() {
      row.querySelectorAll('[data-timed]').forEach(function (el) { el.hidden = mode.value !== 'timed'; });
      ownLocs.hidden = !own.checked;
      // Ende vor Beginn: endet am Folgetag
      var start = times[0].value, end = times[1].value;
      var next = mode.value === 'timed' && start && end && end < start;
      hint.hidden = !next;
      if (next) hint.textContent = 'Endet am Folgetag' + (date.value ? ' (' + dayLabel(addDays(date.value, 1)) + ')' : '') + '.';
    }
    mode.addEventListener('change', update);
    row.addEventListener('input', update);
    own.addEventListener('change', update);
    row.querySelector('[data-remove]').addEventListener('click', function () {
      var list = row.parentNode;
      if (list.querySelectorAll('[data-session]').length > 1) row.remove();
      else row.querySelectorAll('input:not([type=hidden]):not([type=checkbox])').forEach(function (i) { i.value = ''; });
    });
    update();
  }

  function dayLabel(iso) {
    var p = iso.split('-').map(Number);
    var wd = ['So.', 'Mo.', 'Di.', 'Mi.', 'Do.', 'Fr.', 'Sa.'][new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay()];
    return wd + ', ' + String(p[2]).padStart(2, '0') + '.' + String(p[1]).padStart(2, '0') + '.';
  }

  function addDays(iso, n) {
    var p = iso.split('-').map(Number);
    var d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n));
    return d.toISOString().slice(0, 10);
  }

  document.addEventListener('DOMContentLoaded', function () {
    var form = document.querySelector('[data-occurrence-form]');
    if (!form) return;
    var list = form.querySelector('[data-sessions]');
    var tpl = form.querySelector('[data-session-template]');
    list.querySelectorAll('[data-session]').forEach(setupRow);

    var next = 0;
    list.querySelectorAll('[data-session] [data-date]').forEach(function (el) {
      var m = /^s(\d+)_date$/.exec(el.name);
      if (m) next = Math.max(next, Number(m[1]) + 1);
    });

    form.querySelector('[data-add-session]').addEventListener('click', function () {
      var rows = list.querySelectorAll('[data-session]');
      var last = rows[rows.length - 1];
      var html = tpl.innerHTML.replace(/__i__/g, String(next++));
      list.insertAdjacentHTML('beforeend', html);
      var row = list.lastElementChild;
      // Neuer Tag: Folgetag des letzten, gleiche Zeiten
      if (last) {
        var d = last.querySelector('[data-date]').value;
        if (d) row.querySelector('[data-date]').value = addDays(d, 1);
        row.querySelector('[data-mode]').value = last.querySelector('[data-mode]').value;
        var times = last.querySelectorAll('input[type=time]');
        var newTimes = row.querySelectorAll('input[type=time]');
        newTimes[0].value = times[0].value;
        newTimes[1].value = times[1].value;
      }
      setupRow(row);
    });

    // Erstes Datum gesetzt: leere Folgezeilen mit den nächsten Tagen füllen
    list.addEventListener('change', function (e) {
      if (!e.target.matches('[data-date]') || !e.target.value) return;
      var dates = Array.prototype.slice.call(list.querySelectorAll('[data-date]'));
      var idx = dates.indexOf(e.target);
      for (var i = idx + 1; i < dates.length; i++) {
        if (dates[i].value) break;
        dates[i].value = addDays(dates[i - 1].value, 1);
      }
    });
  });
})();

// „Absagen“: Rückfrage samt Folgen der angehakten Felder; gegen doppeltes Abschicken Knopf sperren
document.querySelectorAll('[data-cancel-form]').forEach((form) => {
  form.addEventListener('submit', (e) => {
    const off = (el) => el.closest('.occ-cancel-on') && form.querySelector('[name=cancel_bookings][type=checkbox]:not(:checked)');
    const more = [...form.querySelectorAll('[data-confirm]:checked')].filter((el) => !off(el)).map((el) => el.dataset.confirm);
    if (!window.confirm([form.dataset.cancelForm, ...more].join('\n\n'))) { e.preventDefault(); return; }
    form.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  });
});
