/*! Veranstaltungs-Widget: Einbau-Skript, Meldungsformat v1
 *
 * Einbau: <script src="…/widget.js" data-theme="standard" data-view="list"></script>
 *   data-theme       Schlüssel des Erscheinungsbilds (Verwaltung › Widgets)
 *   data-view        list | event | booking
 *   data-event       Adresse (Slug) der Veranstaltung, bei data-view="event"
 *   data-occurrence  Kennung des Termins, bei data-view="booking"
 *   data-category    Kategorien für die Liste, z. B. "kurse,technik"
 *   data-lang        Sprache des Widgets, z. B. "en" (nur aktive Sprachen, sonst Deutsch)
 *   data-min-height  Höhe in Pixel, bis der Inhalt seine Höhe meldet (Vorgabe 400)
 *   data-title       Titel des Rahmens für Screenreader
 *
 * Meldungen aus dem Rahmen: { ns: "vb-widget", v: 1, id, type, data: {…} }
 *   Neue Angaben kommen in data, neue Arten als neuer type. Unbekanntes wird ignoriert,
 *   damit diese Datei auch nach Erweiterungen weiter funktioniert (wichtig für heruntergeladene Kopien).
 *   type: ready, page { path, title }, height { height }, booked { number, status }, navigate-top { url }
 *
 * Rückkehr nach der Zahlung: Das Skript gibt die Adresse dieser Seite mit (wret). Nach der Zahlung schickt der Server
 * hierher zurück mit ?vbw=<Einmal-Code>; das Skript öffnet damit die Buchung im Widget.
 * Jede Meldung geht zusätzlich als DOM-Ereignis "vb-widget" (detail = Meldung) vom Rahmen aus,
 * z. B. für eine eigene Erfolgsmessung: document.addEventListener("vb-widget", function (e) { … }).
 */
(function () {
  'use strict';
  var ORIGIN = '__ORIGIN__';
  var NS = 'vb-widget';
  var script = document.currentScript;
  if (!script || !window.postMessage) return;
  var d = script.dataset;
  var id = 'w' + Math.random().toString(36).slice(2, 10);
  var view = d.view === 'event' || d.view === 'booking' ? d.view : 'list';
  var path = '/veranstaltungen';
  if (view === 'event' && d.event) path = '/veranstaltungen/' + encodeURIComponent(d.event);
  else if (view === 'booking' && d.occurrence) path = '/buchen/' + encodeURIComponent(d.occurrence);
  else view = 'list';
  var q = ['embed=' + encodeURIComponent(d.theme || 'standard'), 'wid=' + id, 'ws=' + view];
  if (view === 'list' && d.category) q.push('category=' + encodeURIComponent(d.category));
  if (d.lang && /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/i.test(d.lang)) q.push('lang=' + encodeURIComponent(d.lang.toLowerCase()));

  // Rückkehr nach der Zahlung: Der Anbieter schickt zurück auf diese Seite mit ?vbw=<Einmal-Code>.
  // Das erste Widget der Seite öffnet dann die Buchung; der Code verschwindet aus der Adresszeile.
  try {
    var here = new URL(window.location.href);
    var code = here.searchParams.get('vbw');
    here.searchParams.delete('vbw');
    if (code && /^[A-Z0-9]{6,20}$/.test(code) && !window.__vbwTaken) {
      window.__vbwTaken = true;
      path = '/widget/zurueck/' + code;
      if (window.history && history.replaceState) history.replaceState(history.state, '', here.pathname + here.search + here.hash);
    }
    here.hash = '';
    q.push('wret=' + encodeURIComponent(here.toString()));
  } catch (err) { /* sehr alte Browser: ohne Rückkehr ins Widget */ }

  var frame = document.createElement('iframe');
  frame.src = ORIGIN + path + '?' + q.join('&');
  frame.title = d.title || 'Veranstaltungen';
  frame.setAttribute('allow', 'payment');
  frame.setAttribute('scrolling', 'no'); // Höhe kommt per Meldung; ohne Skript (reiner iframe) scrollt der Rahmen
  frame.style.cssText = 'display:block;width:100%;border:0;overflow:hidden;height:' + (parseInt(d.minHeight, 10) || 400) + 'px';
  script.parentNode.insertBefore(frame, script.nextSibling);

  var pages = 0;
  window.addEventListener('message', function (e) {
    if (e.origin !== ORIGIN || e.source !== frame.contentWindow) return;
    var m = e.data;
    if (!m || m.ns !== NS || m.v !== 1 || m.id !== id) return;
    var data = m.data || {};
    if (m.type === 'height') {
      var h = Math.ceil(Number(data.height));
      if (h > 0 && h < 100000) frame.style.height = h + 'px';
    } else if (m.type === 'page') {
      // Beim Weiterklicken im Widget an den Anfang des Widgets scrollen, falls er oben aus dem Bild ist
      if (pages++ > 0 && frame.getBoundingClientRect().top < 0) frame.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (m.type === 'navigate-top') {
      // z. B. zur Zahlung: Anbieter lassen sich nicht im Rahmen öffnen
      var url = String(data.url || '');
      if (/^https:\/\//.test(url) || (ORIGIN.indexOf('http://') === 0 && /^http:\/\//.test(url))) window.location.href = url;
    }
    try { frame.dispatchEvent(new CustomEvent('vb-widget', { bubbles: true, detail: m })); } catch (err) { /* alte Browser */ }
  });
})();
