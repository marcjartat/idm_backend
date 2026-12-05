# Veranstaltungs-Backend (Prototyp)

Generisches Backend für Veranstaltungen mit Anmeldung. Dieser Prototyp enthält **Veranstaltungen** mit Bildern und das optionale Modul **Inhaltsfelder**. Termine, Buchungen und weitere Module folgen.

Technik: Node.js (ab 16.15), Express 4, EJS, MySQL 8.

> **Node 22 einplanen:** Sicherheitskorrekturen für `sanitize-html` (XSS-Umgehungen) und `image-size` (Endlosschleife bei präparierten Bildern) gibt es nur für Node 22. Bis dahin prüft der Upload die Dateisignatur selbst und ruft `image-size` nur für JPG, PNG, WebP und GIF auf; die erlaubten HTML-Tags sind eng begrenzt.

## Starten

```powershell
Copy-Item .env.example .env
npm install
npm run db:up
npm start
```

`.env` enthält die Zugangsdaten für die lokale Datenbank aus `docker-compose.yml`. Ohne sie schlägt die Verbindung fehl.

`npm run db:up` startet MySQL in Docker (`docker-compose.yml`). `npm start` spielt beim Start fehlende Migrationen ein und läuft dann auf http://localhost:3000.

- Verwaltung: http://localhost:3000/admin/events
- Öffentliche Ausgabe: http://localhost:3000/veranstaltungen
- JSON-API: http://localhost:3000/api/events

Eine Anmeldung gibt es noch nicht: Alle Aktionen laufen als „Demo-Benutzer“.

## Aufbau

```
src/
  app.js, server.js, config.js
  db/            Verbindung, Migrationen (SQL-Dateien, in Namensreihenfolge)
  lib/           kleine Helfer (Fehler, Eingaben, Formatierung)
  views/         gemeinsame Vorlagen
  modules/
    users/       Benutzer:innen (vorerst nur Demo-Benutzer)
    files/       gemeinsame Dateiablage für alle Module
    locations/   Orte als Baum (Standort › Gebäude › Stockwerk › Raum, Online)
    events/      Veranstaltungen und ihre Bilder
    categories/  Kategorien mit Farbe für Veranstaltungen und andere Entitäten (optional)
    custom-fields/ Inhaltsfelder für Veranstaltungen und andere Entitäten (optional)
    system/      Verwaltung der Instanz, z. B. Module ein- und ausschalten
```

Jedes Modul exportiert `register(app)` und optional `viewsDir`. Neue Module werden in `src/app.js` eingetragen. Module, die auf `files` verweisen, melden das mit `files.registerReference(tabelle, spalte)`; so löscht das Dateimodul nur Dateien, die niemand mehr verwendet.

Optionale Module erweitern Entitäten wie Veranstaltungen oder Orte über deren `extend(…)` (gemeinsame Vorlage `src/lib/extensions.js`): eigener Formularabschnitt, Prüfung und Speichern in derselben Transaktion, Gründe gegen das Veröffentlichen, Ausgabe auf der Detailseite und in der API. Menüpunkte tragen Module selbst in `app.locals.nav` ein. Wird ein optionales Modul aus `src/app.js` entfernt, läuft der Rest unverändert.

### Module ein- und ausschalten

Unter **Module** (`/admin/modules`) lassen sich optionale Module zur Laufzeit ein- und ausschalten; der Zustand steht in der Tabelle `modules` und gilt auch nach einem Neustart. Ein Modul beschreibt sich mit `label`, `description`, `optional: true`, optional `defaultEnabled` und `requires` (Module, die aktiv sein müssen). Kernmodule sind immer aktiv.

Ausgeschaltet heißt: Routen antworten mit 404 (`modules.gate(name, router)`), Menüpunkte mit `module` verschwinden, Erweiterungen mit `isEnabled()` fallen aus Formular, Prüfung, Ausgabe und API. Daten bleiben erhalten; auch Speichern bei ausgeschaltetem Modul lässt sie unberührt. Der Zustand wird beim Start geladen und im Speicher gehalten. Laufen später mehrere Prozesse, muss er zusätzlich neu geladen werden.

## Migrationen

SQL-Dateien in `src/db/migrations` laufen beim Start in Namensreihenfolge, jeweils einmal (`schema_migrations`); eine Sperre verhindert, dass zwei Prozesse gleichzeitig migrieren. MySQL schreibt Schemaänderungen sofort fest, auch innerhalb einer Transaktion: Scheitert eine Datei mittendrin, bleiben ihre ersten Schritte bestehen. Deshalb pro Datei möglichst nur eine Schemaänderung, oder Schritte, die sich gefahrlos wiederholen lassen. Bereits angewendete Dateien werden nicht mehr geändert, außer um Fehler für neue Installationen zu beheben.

## Regeln im Datenmodell

- Werte mit `default_` an der Veranstaltung werden beim Anlegen eines Termins **kopiert** und dort überschrieben.
- Relative Fristen speichert MySQL in Minuten (`…_before_minutes`); die Oberfläche fragt Tage ab.
- Bildangaben (Titel, Alternativtext, Bildunterschrift) werden von der Datei **live geerbt**, solange `event_images` keinen eigenen Wert hat. Das Copyright gibt es nur an der Datei.
- Mehrzeilige Texte (Kurzbeschreibung, Beschreibung) kommen aus einem einfachen Editor ([Wysi](https://wysi.js.org/), ohne Abhängigkeiten, als Kopie in `public/vendor/wysi`, da nicht auf npm) und werden als bereinigtes HTML gespeichert. Erlaubt sind nur Absätze, Zeilenumbrüche, fett, kursiv, Links und Listen (`src/lib/richtext.js`). Die API liefert zusätzlich `summary_text` als reinen Text.
- Höchstens ein Titelbild je Veranstaltung. Veröffentlichen geht nur, wenn jedes Bild einen Alternativtext hat.
- **Inhaltsfelder** (Modul `custom-fields`) werden einmal pro Instanz und Entität unter „Inhaltsfelder“ festgelegt und erscheinen im Formular jedes Eintrags. Typen: Text mit Formatierung, kurzer Text, Zahl, Ja/Nein, Auswahl. Schlüssel und Typ stehen nach dem Anlegen fest. Ja/Nein-Felder speichern nur „Ja“; kein Eintrag bedeutet „Nein“ und erscheint nicht in der Ausgabe. Felder, die nicht im abgeschickten Formular stehen, bleiben beim Speichern unverändert. Pflichtfelder blockieren das Veröffentlichen; interne Felder erscheinen nicht in Ausgabe und API (`fields: [{ key, label, type, value, … }]`). Felder mit Werten werden deaktiviert statt gelöscht.
- Die Definitionen aller Entitäten liegen in `field_definitions` (Spalte `entity_type`), die Werte je Entität in einer eigenen Tabelle (z. B. `event_field_values`), damit Fremdschlüssel und Löschen per CASCADE funktionieren. Eine Entität macht mit, indem ihr Modul `fieldTarget` angibt (Typ, Bezeichnung, Wertetabelle, Fremdschlüsselspalte, optional `children` für erbende Einträge) und `extend()` anbietet; die Wertetabelle legt sie in ihrer eigenen Migration an. (Ausnahme: `event_field_values` stammt aus der Zeit vor der Verallgemeinerung und liegt in Migration 004.) Siehe `src/modules/custom-fields/targets.js`.
- Inhaltsfelder vererben sich **live** an erbende Einträge, bei Veranstaltungen an Termine (folgen mit dem Termin-Baustein): Ohne „Termine können abweichen“ (`child_override`) gilt immer der Wert der Veranstaltung, mit Haken darf ein Termin einen eigenen Wert haben. Termine sind damit kein eigenes Ziel, sondern bekommen eine Tabelle für Überschreibungen.
- **Orte** bilden einen Baum (`locations.parent_id`). Die Ebenen sind **Ortsarten** (`location_types`), je Instanz frei anlegbar; vorgegeben sind Standort, Gebäude, Stockwerk, Raum und Online. Jede Art darf unter jeder anderen liegen; Arten mit `requires_parent` (Gebäude, Stockwerk, Raum) nicht auf oberster Ebene. Online-Orte haben einen Link statt einer Adresse, keine Unterorte, und der Link erscheint nicht in der API.
- Adresse (als Ganzes), Zeitzone und Anfahrt erben Unterorte **live** vom nächsten übergeordneten Ort, der sie angibt; die Zeitzone fällt zuletzt auf `TIMEZONE` der Instanz zurück (Vorgabe `Europe/Vienna`). Die API liefert die wirksamen Werte samt Herkunft (`address_from`) und Pfad.
- **Farben (Badges)** gibt es an Orten und Kategorien, nur für die Ausgabe: `badge_bg` und `badge_fg` als `#rrggbb` (`src/lib/color.js`, Formularfeld `partials/color.ejs`, Ausgabe `partials/badge.ejs`). Ohne eigene Textfarbe wird sie automatisch Schwarz oder Weiß, je nachdem, was auf dem Hintergrund besser lesbar ist. Liegt der Kontrast unter 4,5:1 (WCAG AA), warnt das Formular, speichert aber. Orte erben die Farbe als Paar live vom übergeordneten Ort. Die API liefert `badge: { bg, fg }` oder `null`.
- Ein Ort lässt sich nur löschen, wenn er keine Unterorte hat und nirgends verwendet wird (`locations.registerReference(tabelle, spalte)`), und nur deaktivieren, wenn seine Unterorte schon deaktiviert sind. Ein Ort kann nicht unter sich selbst oder einem seiner Unterorte liegen.
- **Kategorien** (Modul `categories`) sind je Entität eine einfache Liste mit Bezeichnung, Kürzel, Farbe und Reihenfolge. Ein Eintrag kann mehrere haben; die Reihenfolge der Kategorien bestimmt die Reihenfolge der Badges. Termine übernehmen die Kategorien ihrer Veranstaltung und können sie nicht ändern. Zugeordnete Kategorien werden deaktiviert statt gelöscht; deaktivierte erscheinen nicht in Ausgabe und API. Filter: `/api/events?category=technik,vertrieb` (mindestens eine davon), Liste: `/api/categories/event`. Eine Entität macht mit über `categoryTarget` (wie `fieldTarget`, siehe `src/lib/targets.js`) und eine Zuordnungstabelle (`<fk>`, `category_id`).
- Erweiterungen können zusätzlich Badges für Listen (`badges`) und Filter für Listen und API (`filter`) liefern, siehe `src/lib/extensions.js`.
