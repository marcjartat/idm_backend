# Veranstaltungs-Backend (Prototyp)

Generisches Backend für Veranstaltungen mit Anmeldung. Dieser erste Prototyp enthält nur **Veranstaltungen** mit Bildern. Termine, Buchungen und weitere Module folgen.

Technik: Node.js (ab 16.15), Express 4, EJS, MySQL 8.

## Starten

```powershell
npm install
npm run db:up
npm start
```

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
    events/      Veranstaltungen und ihre Bilder
    event-fields/ Inhaltsfelder für Veranstaltungen (optional)
```

Jedes Modul exportiert `register(app)` und optional `viewsDir`. Neue Module werden in `src/app.js` eingetragen. Module, die auf `files` verweisen, melden das mit `files.registerReference(tabelle, spalte)`; so löscht das Dateimodul nur Dateien, die niemand mehr verwendet.

Optionale Module erweitern Veranstaltungen über `events.extend(…)` (siehe `src/modules/events/extensions.js`): eigener Formularabschnitt, Prüfung und Speichern in derselben Transaktion, Gründe gegen das Veröffentlichen, Ausgabe auf der Detailseite und in der API. Menüpunkte tragen Module selbst in `app.locals.nav` ein. Wird ein optionales Modul aus `src/app.js` entfernt, läuft der Rest unverändert.

## Regeln im Datenmodell

- Werte mit `default_` an der Veranstaltung werden beim Anlegen eines Termins **kopiert** und dort überschrieben.
- Relative Fristen speichert MySQL in Minuten (`…_before_minutes`); die Oberfläche fragt Tage ab.
- Bildangaben (Titel, Alternativtext, Bildunterschrift) werden von der Datei **live geerbt**, solange `event_images` keinen eigenen Wert hat. Das Copyright gibt es nur an der Datei.
- Mehrzeilige Texte (Kurzbeschreibung, Beschreibung) kommen aus einem einfachen Editor ([Wysi](https://wysi.js.org/), ohne Abhängigkeiten, als Kopie in `public/vendor/wysi`, da nicht auf npm) und werden als bereinigtes HTML gespeichert. Erlaubt sind nur Absätze, Zeilenumbrüche, fett, kursiv, Links und Listen (`src/lib/richtext.js`). Die API liefert zusätzlich `summary_text` als reinen Text.
- Höchstens ein Titelbild je Veranstaltung. Veröffentlichen geht nur, wenn jedes Bild einen Alternativtext hat.
- **Inhaltsfelder** (`event_field_definitions`, `event_field_values`) werden einmal pro Instanz unter „Inhaltsfelder“ festgelegt und erscheinen im Formular jeder Veranstaltung. Typen: Text mit Formatierung, kurzer Text, Zahl, Ja/Nein, Auswahl. Schlüssel und Typ stehen nach dem Anlegen fest. Pflichtfelder blockieren das Veröffentlichen; interne Felder erscheinen nicht in Ausgabe und API (`fields: [{ key, label, type, value, … }]`). Felder mit Werten werden deaktiviert statt gelöscht.
- Inhaltsfelder vererben sich **live** an Termine (folgen mit dem Termin-Baustein): Ohne „Termine können abweichen“ gilt immer der Wert der Veranstaltung, mit Haken darf ein Termin einen eigenen Wert haben.
