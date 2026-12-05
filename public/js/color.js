// Farbfeld (partials/color.ejs): Vorschau, automatische Textfarbe und Kontrastwarnung live.
// Gleiche Rechnung wie src/lib/color.js.
(function () {
  function luminance(hex) {
    var ch = [1, 3, 5].map(function (i) {
      var c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }
  function contrast(a, b) {
    var x = luminance(a), y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }
  function autoText(bg) {
    return contrast(bg, '#000000') >= contrast(bg, '#ffffff') ? '#000000' : '#ffffff';
  }

  function setup(root) {
    var q = function (sel) { return root.querySelector(sel); };
    var on = q('[data-on]'), controls = q('[data-controls]'), bg = q('[data-bg]'), mode = q('[data-mode]'),
      fg = q('[data-fg]'), preview = q('[data-preview]'), source = q('[data-source]'), warn = q('[data-warn]');
    var inhBg = preview.getAttribute('data-inherit-bg'), inhFg = preview.getAttribute('data-inherit-fg');

    function update() {
      controls.hidden = !on.checked;
      fg.hidden = mode.value !== 'custom';
      warn.hidden = true;
      if (!on.checked) {
        preview.style.background = inhBg || '';
        preview.style.color = inhFg || '';
        preview.classList.toggle('plain', !inhBg);
        source.textContent = inhBg ? source.getAttribute('data-inherit-text') || 'geerbt' : 'ohne Farbe';
        return;
      }
      var text = mode.value === 'custom' ? fg.value : autoText(bg.value);
      preview.classList.remove('plain');
      preview.style.background = bg.value;
      preview.style.color = text;
      source.textContent = mode.value === 'custom' ? '' : 'Textfarbe automatisch';
      var ratio = contrast(bg.value, text);
      if (ratio < 4.5) {
        warn.hidden = false;
        warn.textContent = 'Schwer lesbar (Kontrast ' + ratio.toFixed(1).replace('.', ',') + ':1, empfohlen mindestens 4,5:1).';
      }
    }
    [on, bg, mode, fg].forEach(function (el) { el.addEventListener('input', update); el.addEventListener('change', update); });
    update();
  }

  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('[data-color-field]').forEach(setup);
  });
})();
