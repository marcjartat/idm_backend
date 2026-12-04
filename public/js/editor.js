/* Einfacher Texteditor (Wysi, https://wysi.js.org): nur fett, kursiv, Listen und Links. */
(function () {
  if (!window.Wysi) return;

  var TOOLS = ['bold', 'italic', '|', 'ul', 'ol', '|', 'link', '|', 'removeFormat'];

  // Wysi übersetzt je Werkzeug: { werkzeug: { 'Englischer Text': 'Übersetzung' } }
  var DE = {
    bold: { Bold: 'Fett' },
    italic: { Italic: 'Kursiv' },
    ul: { 'Bulleted list': 'Aufzählung' },
    ol: { 'Numbered list': 'Nummerierung' },
    link: {
      Link: 'Link',
      URL: 'Adresse',
      'Open link in': 'Öffnen in',
      'Current tab': 'gleichem Tab',
      'New tab': 'neuem Tab',
      'Remove link': 'Link entfernen',
    },
    unlink: { 'Remove link': 'Link entfernen' },
    removeFormat: { 'Remove format': 'Formatierung entfernen' },
    popover: { Cancel: 'Abbrechen', Save: 'Übernehmen' },
    toolbar: { 'Select an item': 'Auswählen' },
  };

  function init() {
    Wysi({ el: 'textarea.rte:not(.short)', tools: TOOLS, translations: DE, height: 220, autoGrow: true });
    Wysi({ el: 'textarea.rte.short', tools: TOOLS, translations: DE, height: 90, autoGrow: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
