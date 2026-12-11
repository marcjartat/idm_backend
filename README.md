# Veranstaltungs-Backend (Prototyp)

Generisches Backend für Veranstaltungen mit Buchung, gedacht als eine Instanz je Kunde. Der Kern enthält **Veranstaltungen** mit Bildern und **Terminen**, **Orte** sowie **Anmeldung und Benutzer** mit Rechten je Bereich. Optionale Module, zur Laufzeit ein- und ausschaltbar: **Kategorien**, **Referent:innen**, **Inhaltsfelder**, **Preise**, **Buchungen und Anfragen**, **Voraussetzungen und Nachweise**, **Nachrichten** (E-Mail, PDF), **Rechnungen** und **Online-Zahlung** mit Stripe, PayPal, Mollie und Unzer sowie **Widgets** für fremde Webseiten.

Technik: Node.js (ab 16.15), Express 4, EJS, MySQL 8.

> **Node 22 einplanen:** Sicherheitskorrekturen für `sanitize-html` (XSS-Umgehungen) und `image-size` (Endlosschleife bei präparierten Bildern) gibt es nur für Node 22. Bis dahin prüft der Upload die Dateisignatur selbst und ruft `image-size` nur für JPG, PNG, WebP und GIF auf; die erlaubten HTML-Tags sind eng begrenzt.

## Starten

App und Datenbank laufen in Docker; Node muss lokal nicht installiert sein.

```powershell
Copy-Item .env.example .env
docker compose up -d --build
```

`.env` enthält die Zugangsdaten für die lokale Datenbank aus `docker-compose.yml`. Ohne sie schlägt die Verbindung fehl. `DB_HOST` und `PORT` setzt `docker-compose.yml` für den Container selbst (Datenbank heißt dort `db`); die `.env` bleibt auch für einen Start ohne Docker brauchbar.

Die App (Node 24) spielt beim Start fehlende Migrationen ein und läuft dann auf http://localhost:3000. `src/` und `public/` sind in den Container eingebunden; bei Änderungen unter `src/` startet sie selbst neu (nodemon, per Abfrage, weil Dateiereignisse unter Windows nicht im Container ankommen). Uploads, PDFs und Mails liegen weiter in `storage/` auf dem Rechner, die Datenbank im Docker-Volume `dbdata`.

- Nach Änderungen an der `.env`: `docker compose up -d` (legt die App mit den neuen Werten neu an; `docker compose restart` liest die `.env` nicht neu)
- Nach Änderungen an `package.json`: `docker compose up -d --build`
- Ausgaben: `docker compose logs -f app`
- Für den Betrieb: `docker build --target prod` (ohne Entwicklungswerkzeuge, ohne eingebundenen Code; `storage/` als Volume nach `/app/storage`)

- Verwaltung: http://localhost:3000/admin/events
- Öffentliche Ausgabe: http://localhost:3000/veranstaltungen
- JSON-API: http://localhost:3000/api/events
- Angaben der Instanz für eigene Frontends: http://localhost:3000/api/config (`?lang=en`): `name` (Absender aus *Nachrichten*), `languages`, `currency`, `terms_url`, eingeschaltete `modules`, `texts.list_intro` (Einleitung der Liste, HTML). Module steuern Angaben über `src/lib/public-config.js` bei.

Die Verwaltung ist nur nach Anmeldung erreichbar (`/anmelden`). Den ersten Admin legt man auf der Kommandozeile an:

```powershell
docker compose exec app npm run user:admin -- name@firma.at "Vorname Nachname"
```

Das gibt einen Link aus, über den die Person ihr Passwort selbst festlegt (7 Tage gültig, nur einmal). Für eine bestehende Adresse macht der Befehl die Person zum Admin und entsperrt sie.

## Aufbau

```
src/
  app.js, server.js, config.js
  db/            Verbindung, Migrationen (SQL-Dateien, in Namensreihenfolge)
  lib/           kleine Helfer (Fehler, Eingaben, Formatierung)
  views/         gemeinsame Vorlagen
  modules/
    users/       Anmeldung, Benutzer:innen, Rechte je Bereich, Sitzungen
    files/       gemeinsame Dateiablage für alle Module
    locations/   Orte als Baum (Standort › Gebäude › Stockwerk › Raum, Online)
    events/      Veranstaltungen mit Bildern und Terminen (occurrences.*)
    speakers/    Referent:innen je Termin, je Tag abweichend (optional)
    categories/  Kategorien mit Farbe für Veranstaltungen und andere Entitäten (optional)
    custom-fields/ Inhaltsfelder für Veranstaltungen und andere Entitäten (optional)
    pricing/     Preisgruppen und Preislisten für Veranstaltungen und Termine (optional)
    bookings/    Buchungsart je Veranstaltung/Termin, Buchungen und Anfragen (optional)
    requirements/ Voraussetzungen je Veranstaltung und Nachweise je teilnehmender Person (optional)
    messages/    E-Mails nach Vorlagen, PDF der Buchung, Versandprotokoll (optional, standardmäßig an)
    invoices/    Rechnungen und Storno-Rechnungen als PDF, Mail, CSV-Export (optional, standardmäßig an)
    payments/    Online-Zahlung beim Buchen, Testzahlung, Erstattung (optional, standardmäßig an)
    widgets/     Veranstaltungen und Buchung auf fremden Webseiten (optional, standardmäßig an)
    payments-stripe/, payments-paypal/, payments-mollie/, payments-unzer/   je ein Zahlungsanbieter (optional, standardmäßig aus)
    system/      Verwaltung der Instanz, z. B. Module ein- und ausschalten
```

Jedes Modul exportiert `register(app)` und optional `viewsDir`. Neue Module werden in `src/app.js` eingetragen. Module, die auf `files` verweisen, melden das mit `files.registerReference(tabelle, spalte)`; so löscht das Dateimodul nur Dateien, die niemand mehr verwendet.

Optionale Module erweitern Entitäten wie Veranstaltungen oder Orte über deren `extend(…)` (gemeinsame Vorlage `src/lib/extensions.js`): eigener Formularabschnitt, Prüfung und Speichern in derselben Transaktion, Gründe gegen das Veröffentlichen, Ausgabe auf der Detailseite und in der API. Menüpunkte tragen Module selbst in `app.locals.nav` ein (`{ href, label, order, group, module? }`). Angemeldete sehen sie in einer Seitenleiste links, gruppiert nach `group` (`content` Inhalte, `sales` Buchung und Abrechnung, `settings` Einstellungen, `views` Ansichten, Liste `app.locals.navGroups` in `src/app.js`; ohne bekannte Gruppe unter „Weitere“). Aktiv markiert ist der Punkt mit dem längsten passenden Pfad; auf schmalen Bildschirmen klappt die Leiste über „Menü“ auf (`public/js/nav.js`). Wird ein optionales Modul aus `src/app.js` entfernt, läuft der Rest unverändert.

### Module ein- und ausschalten

Unter **Module** (`/admin/modules`) lassen sich optionale Module zur Laufzeit ein- und ausschalten; der Zustand steht in der Tabelle `modules` und gilt auch nach einem Neustart. Ein Modul beschreibt sich mit `label`, `description`, `optional: true`, optional `defaultEnabled` und `requires` (Module, die aktiv sein müssen). Kernmodule sind immer aktiv.

Ausgeschaltet heißt: Routen antworten mit 404 (`modules.gate(name, router)`), Menüpunkte mit `module` verschwinden, Erweiterungen mit `isEnabled()` fallen aus Formular, Prüfung, Ausgabe und API. Daten bleiben erhalten; auch Speichern bei ausgeschaltetem Modul lässt sie unberührt. Der Zustand wird beim Start geladen und im Speicher gehalten. Laufen später mehrere Prozesse, muss er zusätzlich neu geladen werden.

### Anmeldung und Benutzer

- **Rechte je Bereich:** Jede Person hat je Bereich *kein Zugriff*, *ansehen* oder *bearbeiten*; Admins dürfen alles, auch Benutzer:innen und Module verwalten. Module melden ihre Verwaltungsseiten mit `require('../../lib/access').registerArea({ key, label, prefixes, module, hint })` als Bereich an. Ansehen heißt GET, bearbeiten alles andere. `/admin`-Pfade ohne Bereich sind nur für Admins. Im Code: `access.can(req.user, bereich, 'read'|'write')`, in Vorlagen `can(…)` und `canPath(pfad)`.
- **Nur ansehen:** Die Seite bekommt die Pfade mit, unter denen die Person ändern darf (`writePaths`). `public/js/access.js` sperrt alle anderen Formulare (Felder grau, Knöpfe weg, reine Aktionsformulare ganz weg) und blendet Links zum Anlegen aus (`…/new`, `…/neu`). Das gilt ohne Anpassung auch für neue Module. Geprüft wird immer auf dem Server.
- **Abschnitte anderer Module** in der Buchung (Rechnungen, Online-Zahlungen, Nachweise) erscheinen nur mit Recht auf deren Bereich. Erstattung oder Stornogebühr beim Stornieren brauchen zusätzlich *bearbeiten* bei Online-Zahlungen bzw. Rechnungen. Test/Produktiv bei Zahlungsanbietern umschalten dürfen nur Admins.
- **Passwörter** setzt jede Person selbst über einen Link per E-Mail: Einladung (7 Tage) oder „Passwort vergessen“ (60 Minuten), jeweils nur einmal gültig. Gespeichert wird nur ein scrypt-Hash; mindestens 10 Zeichen. Wer einen Link einlöst oder das Passwort ändert, wird auf anderen Geräten abgemeldet.
- **Sperre:** Nach 5 Fehlversuchen ist das Konto 15 Minuten gesperrt (Admins können entsperren), dazu höchstens 20 Versuche je IP-Adresse in 15 Minuten. Die Fehlermeldung verrät nicht, ob es die Adresse gibt.
- **Sitzungen** liegen in `user_sessions` (nur der Hash des Cookies). Sie enden nach `SESSION_IDLE_HOURS` Stunden ohne Aktivität (Standard 12) und spätestens nach `SESSION_MAX_DAYS` Tagen (Standard 14). Das Cookie ist HttpOnly, SameSite=Lax und bei https-`PUBLIC_URL` Secure. Formulare der Verwaltung werden nur von der eigenen Adresse angenommen (Prüfung von Origin/Referer).
- **Deaktivieren** beendet alle Sitzungen der Person. Die letzte aktive Admin-Person lässt sich weder deaktivieren noch herabstufen, und niemand kann sich selbst deaktivieren.
- Zwei-Faktor-Anmeldung ist noch nicht eingebaut.

### Sprachen und Übersetzungen

- **Sprachen** (Verwaltung › Sprachen, nur Admins): Deutsch ist die Hauptsprache, immer vollständig und Ersatz für fehlende Übersetzungen. Weitere Sprachen lassen sich hinzufügen, ausblenden (Übersetzungen bleiben) und ordnen. Die Verwaltung selbst bleibt deutsch.
- **Sprache je Anfrage:** `?lang=en` auf öffentlichen Seiten und in der API (nur aktive Sprachen, sonst Deutsch); steht in `req.lang`. Die API nennt `lang` und unter `fallback` die Felder, die mangels Übersetzung auf Deutsch kommen. Der Slug bleibt in allen Sprachen derselbe (deutsch).
- **Redaktionelle Inhalte** übersetzt jedes Modul in einer eigenen Tabelle `<entität>_translations` über `lib/translations.js` (lesen, speichern, über Deutsch legen, Stand je Sprache). Im Formular erscheinen Sprach-Reiter (`partials/langtabs`), Felder `tr_<sprache>_<feld>`; in Listen zeigen Kürzel, welche Sprachen vollständig, teilweise oder gar nicht übersetzt sind. Übersetzbar sind: Veranstaltungen (Titel, Kurzbeschreibung, Beschreibung, Hinweise zu Voraussetzungen), Kategorien, Orte (Name, Anfahrt), Inhaltsfelder (Bezeichnung, Hilfetext, Auswahlwerte; Werte von Text-Feldern je Eintrag in `field_value_translations`, interne Felder nicht), Preisgruppen (Bezeichnung) und Voraussetzungen (Bezeichnung, Erläuterung, Bezeichnung der Angabe). Kurze Angaben stehen unter „Übersetzungen“ im Formular (`partials/trfields`), Texte der Inhaltsfelder aufklappbar unter dem Feld. Bei Auswahlfeldern wird immer der deutsche Wert gespeichert; die API zeigt unter `display` die Übersetzung. Eigene Werte von Terminen (abweichende Inhaltsfelder) sind noch nicht übersetzbar.
- **Land am Ort** ist ein ISO-Code (`country_code`, Auswahlliste). Die API liefert `address.country_code` und `address.country` als Namen in der Sprache der Anfrage (aus Intl, keine eigene Liste).
- **Oberflächentexte** (Statustexte usw., was Kund:innen sehen): Vorgaben in `src/i18n/<sprache>.json` (Deutsch ist die Quelle aller Schlüssel), Abweichungen aus der Verwaltung (Übersetzungen, eigener Bereich für die Rechte) in `ui_translations`. Im Code `require('./lib/i18n').t(lang, 'booking.status.confirmed')`. Ein leeres Feld in der Verwaltung stellt die Vorgabe wieder her.
- **Öffentliche Seiten** (Liste, Veranstaltung, Buchungsformular) erscheinen in der Sprache von `?lang`: Oberflächentexte, Inhalte, Datum (`de-AT`, `en-GB`, `it-IT`, `es-ES`, sonst die Sprache selbst) und Beträge. Die Hilfen dafür setzt das i18n-Modul je Anfrage in die Ansichten (`src/lib/i18n-views.js`: `t`, `formatDate`, `formatDateRange`, `formatSessionTime`, `formatDateTime`, `formatMoneyBooking`, `countryName`, `withLang` für Links). Die Verwaltung bleibt deutsch. Links und Formulare behalten `?lang`.
- **Buchungen** merken sich ihre Sprache (`?lang` des Formulars, `lang` im JSON oder `?lang` bei der API). Fehlermeldungen kommen in dieser Sprache, die Positionen („Participation …“) werden beim Anlegen in ihr geschrieben. Die Seite der Buchenden, `GET /api/bookings/:token`, Mails an die buchende Person, das PDF der Buchung und die Rechnungen folgen der Sprache der Buchung (die Seite und die API mit `?lang` auch einer anderen). Nachrichten ans Team bleiben deutsch.

## Migrationen

SQL-Dateien in `src/db/migrations` laufen beim Start in Namensreihenfolge, jeweils einmal (`schema_migrations`); eine Sperre verhindert, dass zwei Prozesse gleichzeitig migrieren. MySQL schreibt Schemaänderungen sofort fest, auch innerhalb einer Transaktion: Scheitert eine Datei mittendrin, bleiben ihre ersten Schritte bestehen. Deshalb pro Datei möglichst nur eine Schemaänderung, oder Schritte, die sich gefahrlos wiederholen lassen. Bereits angewendete Dateien werden nicht mehr geändert, außer um Fehler für neue Installationen zu beheben.

## Regeln im Datenmodell

- Werte mit `default_` an der Veranstaltung werden beim Anlegen eines Termins **kopiert** und dort überschrieben. `default_days` und die üblichen Uhrzeiten füllen die Tage eines neuen Termins vor.
- Relative Fristen speichert MySQL in Minuten (`…_before_minutes`); die Oberfläche fragt Tage ab.
- Bildangaben (Titel, Alternativtext, Bildunterschrift) werden von der Datei **live geerbt**, solange `event_images` keinen eigenen Wert hat. Das Copyright gibt es nur an der Datei.
- Mehrzeilige Texte (Kurzbeschreibung, Beschreibung) kommen aus einem einfachen Editor ([Wysi](https://wysi.js.org/), ohne Abhängigkeiten, als Kopie in `public/vendor/wysi`, da nicht auf npm) und werden als bereinigtes HTML gespeichert. Erlaubt sind nur Absätze, Zeilenumbrüche, fett, kursiv, Links und Listen (`src/lib/richtext.js`). Die API liefert zusätzlich `summary_text` als reinen Text.
- **Kontakt** (Migration 041): An der Veranstaltung E-Mail und Telefon (API `contact: { email, phone }`, sonst `null`), am Termin abweichend (leer = von der Veranstaltung; Termine liefern den wirksamen Kontakt). Dazu „Antwortadresse der Mails zu Buchungen“: Antworten auf Mails an Buchende gehen dorthin; leer = Kontakt-E-Mail des Termins bzw. der Veranstaltung, ohne beide die allgemeine Antwortadresse unter *Nachrichten*. Team-Mails nutzen weiter die allgemeine.
- **Übersetzbare kurze Hinweise** (Migration 041): Titel bzw. Notiz eines Tages, öffentlicher Hinweis des Termins und Hinweis an Preiszeilen haben je Sprache ein Feld in den Formularen; gespeichert als JSON an der Zeile (`note_tr`, `src/lib/note-tr.js`), weil Preiszeilen beim Speichern neu geschrieben werden. API mit `?lang`: `note` in der Sprache, sonst Deutsch, und je Tag, Preis und Termin `fallback: ["note"]`, wenn Deutsch einspringt. Mails und PDF zeigen die Tage in der Sprache der Buchung. Duplizieren übernimmt die Übersetzungen.
- **Reihen** (Modul `series`, optional, Migration 040): verbinden gleichartige Veranstaltungen mit eigenem Inhalt, z. B. mehrere Ausgaben einer Schulung (Menü *Reihen*: Name übersetzbar, Schlüssel). Eine Veranstaltung gehört zu höchstens einer Reihe (`event_series_members`), Auswahl im Formular der Veranstaltung, Duplizieren übernimmt sie. API: an Veranstaltungen (und deren Terminen) `series: { id, key, name, events: [{ id, slug, title }] }` mit den anderen veröffentlichten Veranstaltungen der Reihe; Filter `?series=schluessel` (mehrere mit Komma) für `/api/events` und `/api/occurrences`; Liste `/api/series`. Die öffentliche Seite zeigt „Weitere Veranstaltungen der Reihe …“. Wiederholungen derselben Veranstaltung sind dagegen weitere Termine (Preise erben, je Termin abweichend möglich).
- Die **Terminliste im Formular der Veranstaltung** zeigt kommende Termine offen und vergangene eingeklappt (neueste zuerst), mit Link auf die gefilterte Terminliste.
- **Veranstaltung duplizieren** („Als Entwurf kopieren“ in der Seitenleiste): Kopie als Entwurf, Titel mit „(Kopie)“, neue Adresse. Übernommen werden Texte samt Übersetzungen, Vorgaben, Bilder (Verweis auf dieselben Dateien; Entfernen in der Kopie lässt das Original unberührt) und über `copy(conn, fromId, toId)` der Erweiterungen Kategorien, Inhaltsfelder samt Übersetzungen, Preise, Buchungsart und Voraussetzungen. Termine, Buchungen und Anfragen nicht.
- Höchstens ein Titelbild je Veranstaltung. Veröffentlichen geht nur, wenn jedes Bild einen Alternativtext hat.
- **Inhaltsfelder** (Modul `custom-fields`) werden einmal pro Instanz und Entität unter „Inhaltsfelder“ festgelegt und erscheinen im Formular jedes Eintrags. Typen: Text mit Formatierung, kurzer Text, Zahl, Ja/Nein, Auswahl. Schlüssel und Typ stehen nach dem Anlegen fest. Ja/Nein-Felder speichern nur „Ja“; kein Eintrag bedeutet „Nein“ und erscheint nicht in der Ausgabe. Felder, die nicht im abgeschickten Formular stehen, bleiben beim Speichern unverändert. Pflichtfelder blockieren das Veröffentlichen; interne Felder erscheinen nicht in Ausgabe und API (`fields: [{ key, label, type, value, … }]`). Felder mit Werten werden deaktiviert statt gelöscht.
- Die Definitionen aller Entitäten liegen in `field_definitions` (Spalte `entity_type`), die Werte je Entität in einer eigenen Tabelle (z. B. `event_field_values`), damit Fremdschlüssel und Löschen per CASCADE funktionieren. Eine Entität macht mit, indem ihr Modul `fieldTarget` angibt (Typ, Bezeichnung, Wertetabelle, Fremdschlüsselspalte, optional `children` für erbende Einträge) und `extend()` anbietet; die Wertetabelle legt sie in ihrer eigenen Migration an. (Ausnahme: `event_field_values` stammt aus der Zeit vor der Verallgemeinerung und liegt in Migration 004.) Siehe `src/modules/custom-fields/targets.js`.
- Inhaltsfelder vererben sich **live** an erbende Einträge, bei Veranstaltungen an Termine: Ohne „Termine können abweichen“ (`child_override`) gilt immer der Wert der Veranstaltung, mit Haken darf ein Termin einen eigenen Wert haben. Termine sind damit kein eigenes Ziel, sondern bekommen eine Tabelle für Überschreibungen (`children.table` im `fieldTarget`). Ja/Nein speichert dort auch „Nein“, damit ein Termin ein „Ja“ überschreiben kann.
- **Orte** bilden einen Baum (`locations.parent_id`). Die Ebenen sind **Ortsarten** (`location_types`), je Instanz frei anlegbar; vorgegeben sind Standort, Gebäude, Stockwerk, Raum und Online. Jede Art darf unter jeder anderen liegen; Arten mit `requires_parent` (Gebäude, Stockwerk, Raum) nicht auf oberster Ebene. Online-Orte haben einen Link statt einer Adresse, keine Unterorte, und der Link erscheint nicht in der API.
- Adresse (als Ganzes), Zeitzone und Anfahrt erben Unterorte **live** vom nächsten übergeordneten Ort, der sie angibt; die Zeitzone fällt zuletzt auf `TIMEZONE` der Instanz zurück (Vorgabe `Europe/Vienna`). Die API liefert die wirksamen Werte samt Herkunft (`address_from`) und Pfad.
- **Farben (Badges)** gibt es an Orten und Kategorien, nur für die Ausgabe: `badge_bg` und `badge_fg` als `#rrggbb` (`src/lib/color.js`, Formularfeld `partials/color.ejs`, Ausgabe `partials/badge.ejs`). Ohne eigene Textfarbe wird sie automatisch Schwarz oder Weiß, je nachdem, was auf dem Hintergrund besser lesbar ist. Liegt der Kontrast unter 4,5:1 (WCAG AA), warnt das Formular, speichert aber. Orte erben die Farbe als Paar live vom übergeordneten Ort. Die API liefert `badge: { bg, fg }` oder `null`.
- Ein Ort lässt sich nur löschen, wenn er keine Unterorte hat und nirgends verwendet wird (`locations.registerReference(tabelle, spalte)`), und nur deaktivieren, wenn seine Unterorte schon deaktiviert sind. Ein Ort kann nicht unter sich selbst oder einem seiner Unterorte liegen.
- **Kategorien** (Modul `categories`) sind je Entität eine einfache Liste mit Bezeichnung, Kürzel, Farbe und Reihenfolge. Ein Eintrag kann mehrere haben; die Reihenfolge der Kategorien bestimmt die Reihenfolge der Badges. Termine übernehmen die Kategorien ihrer Veranstaltung und können sie nicht ändern. Zugeordnete Kategorien werden deaktiviert statt gelöscht; deaktivierte erscheinen nicht in Ausgabe und API. Filter: `/api/events?category=technik,vertrieb` (mindestens eine davon), Liste: `/api/categories/event`. Eine Entität macht mit über `categoryTarget` (wie `fieldTarget`, siehe `src/lib/targets.js`) und eine Zuordnungstabelle (`<fk>`, `category_id`).
- Erweiterungen können zusätzlich Badges für Listen (`badges`) und Filter für Listen und API (`filter`) liefern, siehe `src/lib/extensions.js`.

## Termine

- Ein **Termin** (`event_occurrences`) gehört zu einer Veranstaltung und besteht aus einem oder mehreren **Tagen** (`event_occurrence_sessions`); mehrere Zeitblöcke an einem Tag sind mehrere Zeilen. Gebucht wird immer der ganze Termin.
- Ein Tag hat ein Datum und eine Zeitangabe: mit Uhrzeit (Ende optional; eine Endzeit vor dem Beginn heißt „endet am Folgetag“, z. B. 20:00–05:00), ganztägig oder „Zeit wird noch bekannt gegeben“. Gespeichert werden **lokale** Daten und Zeiten in der Zeitzone des Termins (`src/lib/time.js`). Die Zeitzone kommt aus dem ersten Ort mit Angabe, sonst aus `TIMEZONE`. `first_date`, `last_date`, `starts_at` und `ends_at` (UTC) werden beim Speichern abgeleitet und dienen zum Sortieren, Filtern und für die Fristen.
- **Orte:** Ein Termin kann mehrere Orte haben (hybrid, z. B. Raum und Online); ein Tag kann eigene Orte haben, sonst gelten die des Termins. Verwendete Orte lassen sich nicht löschen.
- **Status:** Entwurf, veröffentlicht, abgesagt. Öffentlich sind veröffentlichte und abgesagte Termine veröffentlichter Veranstaltungen, bis sie vorbei sind. „Vorbei“ ergibt sich aus `ends_at`.
- **Anmeldung:** öffnet bzw. schließt die angegebenen Tage vor Beginn des ersten Tags. Die API liefert `registration: { opens_at, closes_at, state, is_open }`.
- **Duplizieren** legt eine Kopie als Entwurf mit neuem ersten Tag an; alle Tage verschieben sich mit. Erweiterungen kopieren ihre Daten über `copy(conn, fromId, toId)`.
- Tage behalten beim Speichern ihre ID, damit Erweiterungen (z. B. Referent:innen je Tag) daran hängen können.
- Termine haben eigene Erweiterungspunkte (`events.extendOccurrence`, `src/modules/events/occurrence-extensions.js`). Kategorien und Inhaltsfelder kommen von der Veranstaltung; Inhaltsfelder dürfen, wo erlaubt, abweichen.
- **API:** `/api/occurrences` (Filter: `when=upcoming|past|all`, `from`, `to`, `event`, `location` inkl. Unterorte, `city` = Stadt des obersten Orts, mehrere mit Komma, `category`), `/api/occurrences/:id`. Je Termin **Standort** `site: { id, name, city, country_code, country, is_online, badge }` = oberster Ort im Baum (bei mehreren der erste vor Ort, sonst online) und `sites` (alle, ohne Doppelte). `/api/events` liefert `next_occurrence`, `/api/events/:slug` die kommenden `occurrences`. Je Veranstaltung `duration: { days, text }` aus „Anzahl Tage“ (z. B. „3 Tage“, in der Sprache von `?lang`; `null` ohne Angabe), etwa für Anfragen ohne Termin.
- **Referent:innen** (Modul `speakers`): Personenliste mit öffentlichen Angaben (Name, Funktion, Organisation, Kurzvorstellung) und internen (E-Mail, Telefon). Zuordnung je Termin, an einzelnen Tagen abweichend (ab dem ersten Speichern). Die API liefert je Person `session_ids`, also die Tage, an denen sie dabei ist.

## Preise

Modul `pricing` (optional), generisch über `priceTarget` wie Kategorien und Inhaltsfelder.

- **Preisgruppen** (`price_groups`, Menü *Preisgruppen*) gelten für die ganze Instanz, z. B. Standard, Partner, Mitglied. Verwendete Gruppen lassen sich nicht löschen, nur deaktivieren; bestehende Preise bleiben dann gültig.
- Eine **Preisliste** hat eine Preisart (keine Angabe, Preise, kostenlos, auf Anfrage) und Preiszeilen. Eine Zeile: Gruppe, Betrag **brutto** in Cent, Einheit (pro Person, pro Person und Stunde, pro Person und Tag, pauschal je Buchung), Steuersatz, öffentlich ja/nein, Hinweis und optionale Bedingungen:
  - Buchungszeitraum: buchbar ab/bis Datum und/oder bis *n* Tage vor dem ersten Tag (Frühbucher)
  - Terminzeitraum: nur für Termine, die in diesem Zeitraum beginnen (Saison), nur an der Veranstaltung
  - Ort: nur für diesen Ort samt Unterorten (Online, Raum, Bereich im Saal)
- **Regel:** Gelten mehrere Zeilen einer Gruppe, gewinnt die mit der niedrigsten Gesamtsumme (`src/modules/pricing/pricing.calc.js`, ohne Datenbank, später auch für Buchungen). Unterscheiden sich Preise nach Ort, gibt es je Ort einen Preis. Stundenpreise brauchen Tage mit fester Beginn- und Endzeit.
- **Termine** erben die Liste ihrer Veranstaltung live. Mit „Eigene Preise“ ersetzt ein Termin sie vollständig (vorbefüllt mit den geerbten Zeilen); Duplizieren kopiert eigene Preise mit. Das Terminformular zeigt, was heute gilt.
- Die wirksamen Preise werden erst bei der Ausgabe ermittelt. Die API liefert an Terminen `pricing: { mode, inherited, currency, prices, from }` (nur öffentliche Zeilen), an Veranstaltungen `pricing: { mode, from }` mit dem günstigsten Preis der kommenden Termine. Beträge in Cent, dazu `net_amount`, `total` (für eine Person) und `valid_until` (letzter Buchungstag zu diesem Preis).
- **„ab“-Preise:** Eine Zeile kann als „ab“-Preis markiert werden (Betrag erscheint als „ab 40 €“). Zusätzlich kann eine Preisliste öffentlich je Preisgruppe nur den günstigsten Preis als „ab …“ zeigen, z. B. bei vielen Tisch- oder Bereichspreisen; die Verwaltung zeigt weiter alle. Die API liefert dafür `display` (`all`/`from`) und je Preis `is_from`.
- Konfiguration: `CURRENCY` (Vorgabe EUR) und `DEFAULT_TAX_RATE` (Vorgabe 20) für neue Zeilen.
- Buchungen frieren den Preis ein (siehe unten). Rabatte, Gutscheine, Zahlungsanbieter und Rechnung werden eigene Module.

## Buchungen

Modul `bookings` (optional). Erweitert Veranstaltungen und Termine; andere Module hängen sich über `extendBooking(…)` an das Buchungsformular und die Buchungsseiten (`src/modules/bookings/booking-extensions.js`).

- **Buchungsart** an der Veranstaltung, Termine erben sie oder haben eine eigene: *direkt buchen*, *nur Anfrage*, *externes Buchungssystem* oder *keine Buchung*. Ohne Einstellung gilt „keine Buchung“.
- **Externe Buchungssysteme** (*Buchung und Abrechnung › Externe Buchungssysteme*, `booking_systems`, Migration 037): Katalog mit Name (intern), Adresse (optional, Platzhalter `{occurrence_id}`, `{event_slug}`, `{date}`), Beschriftung und Hinweis für Buchende; Beschriftung und Hinweis übersetzbar. Die Buchungsart „extern“ wählt einen Eintrag. Mit Adresse gibt es einen Knopf, ohne Adresse (z. B. „Nur über Partnerportal“) nur die Beschriftung als Kennzeichnung und den Hinweis. Verwendete Einträge lassen sich nur deaktivieren. Bisherige Links je Veranstaltung bzw. Termin wurden beim Umstellen zu Katalog-Einträgen.
- **Anfragen ohne Termin** (Migration 038): An der Veranstaltung (Buchungsart direkt oder Anfrage) lässt sich „Anfragen ohne Termin möglich“ ankreuzen. Dann gibt es auf der Seite der Veranstaltung „Termin anfragen“ (`/veranstaltungen/:slug/anfrage`: Name, E-Mail, Telefon, Firma, Anzahl Personen, Nachricht) und die API `POST /api/events/:slug|:id/requests`. Die Anfrage ist eine Buchung mit Status „angefragt“ ohne Termin (`occurrence_id` leer; jede Buchung hat `event_id`), Preis offen. Mails: „Anfrage ohne Termin eingegangen“ an die Person, die Team-Mail wie sonst. In der Verwaltung: Hinweis über der Buchungsliste, Filter „nur ohne Termin“, Hinweis an der Veranstaltung und ihren Terminen; in der Anfrage „Termin zuweisen“ (kommende, nicht abgesagte Termine derselben Veranstaltung). Optional „Anfragen ab … Personen“ (Mindestanzahl, `min_quantity` in `…/requests/options`, sonst 422 in der Sprache der Anfrage). Bestätigen geht erst mit Termin; der Preis wird dann berechnet (je Person der günstigste öffentliche Preis, wie beim Neuberechnen).
- **Abgefragt wird** (direkt und Anfrage): *Namen aller Teilnehmenden* oder *nur die Anzahl* (z. B. Ballkarten: je Preis eine Anzahl, keine Namen, keine Voraussetzungen je Person). `bookings.quantity` hält die belegten Plätze in beiden Fällen; die API meldet den Fall in `participant_mode` und nimmt dann `quantity` bzw. `tickets: [{ price, quantity }]`.
- **Buchung und Anfrage** liegen in derselben Tabelle `bookings` und unterscheiden sich im Status: `requested` (Anfrage), `waitlisted`, `pending` (später: wartet auf Online-Zahlung), `confirmed`, `declined`, `cancelled`. Nummer je Jahr fortlaufend (`number_sequences`, Präfix `BOOKING_NUMBER_PREFIX`).
- **Wer bucht:** jede:r, als Gast (später mit Konto vorausgefüllt, Spalte `user_id`). Eine buchende Person meldet sich selbst und/oder weitere Personen an. Personendaten stehen vorerst in der Buchung (später Personen/CRM).
- **Plätze:** Direkte Buchungen prüfen die Plätze des Termins unter Sperre; ausgebucht mit Warteliste → `waitlisted`. Anfragen belegen keinen Platz; beim Bestätigen wird geprüft (Überbuchen nur mit Häkchen). Bei „extern“ zählt die App keine Plätze.
- **Preise** kommen aus dem Modul `pricing` (alle öffentlichen Einzelpreise, auch bei „ab“-Anzeige). Je Person wird ein Preis gewählt, pauschale Preise zählen einmal je Buchung. Positionen speichern Betrag, Steuersatz, Gruppe und Ort als Text (eingefroren). Bei Anfragen gilt der Preis je nach Einstellung *bei der Anfrage* oder *bei der Bestätigung* (dann neu berechnet; Vorgabe `BOOKING_PRICE_FIXED_AT`).
- **Zahlung:** vorerst nur auf Rechnung; Zahlungsstatus `none`/`open`/`paid`/`refunded`, in der Verwaltung von Hand gesetzt.
- **Seiten:** Formular `/buchen/:terminId` (multipart, mit Falle für Bots), Seite der Buchenden `/buchung/:token` (geheimer Link, druckbar als Bestätigung), Verwaltung `/admin/bookings` mit Bestätigen, Ablehnen, Stornieren, Zahlung, interner Notiz. Termine mit Buchungen lassen sich nicht löschen (`deleteErrors` in den Erweiterungen).
- **API:** Veranstaltungen liefern `booking: { mode, event_request, request_api_url, system }`, Termine `booking: { mode, state, seats_left, label, url, can_book }`, bei „extern“ zusätzlich `note` und `system: { id, name, label, note, url }` (`url` null und `can_book` false ohne Adresse). `GET /api/occurrences/:id/bookings/options` nennt die wählbaren Preise, Zahlungsarten und (Modul Voraussetzungen) unter `requirements` je Person, was abgefragt wird. `POST /api/occurrences/:id/bookings` legt eine Buchung an (JSON: `booker`, `participants`, `message`, `terms_accepted`, `payment`, `website` als Bot-Falle). Nachweise je Person unter `requirements: { <key>: { confirmed, value } }`; mit Dateien als `multipart/form-data` mit Feld `booking` (das JSON) und je Datei Feld `file.<person>.<key>` (`self` oder Index in `participants`). Die Antwort enthält `token`.
- **API für eigene Frontends** (über den geheimen Link der Buchung): `GET /api/bookings/:token` (Status, Positionen, Steuern, Zahlung, `requirements` mit offenen Nachweisen, `payments` mit wählbaren Anbietern), `POST /api/bookings/:token/proofs/:id` (Nachweis nachreichen, JSON oder multipart mit Feld `file`), `POST /api/bookings/:token/payments` (`{ provider, return_url }` → `redirect_url` zum Anbieter). Nach der Zahlung geht es auf `return_url` zurück mit `?zahlung=paid|processing|failed`; erlaubt sind nur Origins aus `BOOKING_RETURN_ORIGINS` (.env).
- **Buchungsseite im eigenen Frontend:** Mit `BOOKING_PAGE_URL` (z. B. `https://www.example.com/buchung/{token}`) zeigen die Links in E-Mails und PDF (Platzhalter `{{link}}`) auf das Frontend statt auf `/buchung/:token`. Ohne `return_url` geht es nach der Zahlung ebenfalls dorthin zurück, und der Origin dieser Adresse ist automatisch als Rückkehr erlaubt. Die Buchungsseite dieser App bleibt erreichbar (z. B. für Widgets).
- Konfiguration: `BOOKING_TERMS_URL` (gesetzt = Zustimmung zu den Teilnahmebedingungen verpflichtend), `BOOKING_DEFAULT_COUNTRY`, `BOOKING_TOP_COUNTRIES` (Länder oben in der Auswahl, Vorgabe `AT,DE,CH,IT,LI`). Das Land ist eine Auswahl nach ISO 3166-1, Namen auf Deutsch aus `Intl`.
- **In der Verwaltung anlegen** (`/admin/bookings/neu`, auch vom Termin aus): dasselbe Formular wie öffentlich, aber immer als bestätigte Buchung, auch bei Anfrage-Terminen, ohne öffentliche Buchung, außerhalb der Anmeldefrist oder für nicht veröffentlichte Termine (nicht für abgesagte). Nicht öffentliche Preise sind wählbar, bezahlt wird auf Rechnung, ohne Zustimmung zu den Bedingungen. Optionen: Überbuchung zulassen, Bestätigung (und Rechnung) per E-Mail schicken, interne Notiz. `source = admin`; die Mail ans Team entfällt.
- Noch nicht: Ändern einer bestehenden Buchung (Personen, Preise). E-Mails, Rechnungen und Online-Zahlung sind eigene Module (siehe unten).

## Voraussetzungen

Modul `requirements` (optional).

- **Liste** (`requirements`, Menü *Voraussetzungen*) für die ganze Instanz, z. B. „Kälteschein Kategorie A“. Je Eintrag: was abgefragt wird – Bestätigung „erfülle ich“, eine Angabe (z. B. Nummer) und/oder eine Datei.
- **An der Veranstaltung** ausgewählt, je mit Zeitpunkt *beim Buchen verpflichtend* oder *nachreichen bis n Tage vor Beginn*; Termine übernehmen sie. Dazu „Weitere Hinweise“ als freier Text. Das frühere Inhaltsfeld „Voraussetzungen“ wurde dabei übernommen und deaktiviert (Migration 023; die alten Werte bleiben im Feld erhalten).
- **Beim Buchen** je teilnehmender Person abgefragt. Nachweise haben den Status offen, eingereicht, geprüft oder abgelehnt (mit Begründung, die die Person sieht). Nachreichen über den Link der Buchung; Prüfen in der Buchung oder gesammelt unter *Nachweise* (`/admin/requirements/proofs`, nach Frist sortiert).
- **Dateien** sind privat (`files.is_private`): nicht über `/files/:id`, nur über die Verwaltung bzw. den Link der Buchung.

## Nachrichten (E-Mails und PDF)

Modul `messages` (optional, standardmäßig an, braucht `bookings`). Menü *Nachrichten*.

- **Vorlagen** je Anlass: Buchung bestätigt, Anfrage eingegangen, Warteliste, Anfrage bzw. Warteliste bestätigt, Anfrage abgelehnt, Buchung storniert, Nachweis abgelehnt, Erinnerung an fehlende Nachweise, Hinweis ans Team. Standardtexte in `src/modules/messages/templates.js`; geänderte Texte in `message_templates` (keine Zeile = Standard, „Zurücksetzen“ löscht die Zeile). Je Vorlage: Betreff, formatierter Text mit Platzhaltern (`{{vorname}}`, `{{positionen}}`, `{{link}}` …), PDF anhängen, an/aus. Unbekannte Platzhalter werden beim Speichern abgelehnt. Vorschau mit der letzten Buchung oder Beispieldaten.
- **Sprachen der Vorlagen:** Vorlagen an die buchende Person gibt es je aktiver Sprache (Wahl oben im Editor, `?sprache=en`). Mitgeliefert sind Englisch, Italienisch und Spanisch (`src/modules/messages/templates.i18n.js`); eigene Texte liegen in `message_template_translations` (Migration 036). Reihenfolge: eigener Text, mitgelieferte Übersetzung, deutscher Text. Wer den mitgelieferten Text unverändert speichert, legt nichts Eigenes an. PDF-Anhang und an/aus gelten für alle Sprachen (unter Deutsch). Platzhalter heißen in jeder Sprache gleich; ihre Werte (Datum, Beträge, Status, Titel, Orte, Nachweise) kommen in der Sprache der Buchung. Die Liste zeigt je Vorlage, welche Sprachen einen Text haben.
- **Ausgelöst** über Ereignisse (`src/lib/events.js`: `booking.created`, `booking.confirmed`, `booking.declined`, `booking.cancelled`, `proof.rejected`), nach dem Speichern. Beim Bestätigen, Ablehnen und Stornieren lässt sich die Benachrichtigung abhaken. In der Buchung: Protokoll, „Nochmals senden“, Nachricht von Hand senden, PDF ansehen.
- **Versand** über die Warteschlange `outbox` (`src/lib/outbox.js`), alle 5 Sekunden im Hintergrund (`src/lib/jobs.js`). Fehler werden nach 1, 5, 30, 120 und 360 Minuten neu versucht, danach „fehlgeschlagen“ (erneut anstoßbar). Ungültige Adressen scheitern sofort. Die Warteschlange ist für spätere Webhooks und Anbindungen gedacht (`outbox.registerChannel`).
- **PDF** der Buchung (pdfkit): Bestätigung, Anfrage, Warteliste oder Storno je nach Status, in der Sprache der Buchung, mit Logo, Absenderzeilen und Fußzeile aus *Absender und Layout* (Absender, Anschrift und Fußzeile sind nicht übersetzbar). Anhang der Mail (beim Versand erzeugt) und auf der Seite der Buchenden (`/buchung/:token/pdf`).
- **Erinnerung** an fehlende Nachweise einmal je Nachweis, n Tage vor der Frist (Einstellung; stündlich geprüft).
- Konfiguration: `PUBLIC_URL` (Links in Mails und PDF), `MAIL_TRANSPORT` (`file` = nur nach `MAIL_DIR` schreiben, nichts geht hinaus; `smtp` = verschicken), `MAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`.
- **Mailversand in der Verwaltung** (*Mailversand*, `/admin/mail`, nur Admins, Kernmodul `system`): Versandart (SMTP oder nur speichern), Absenderadresse, Server, Port, Verschlüsselung (STARTTLS Pflicht, TLS von Anfang an, unverschlüsselt), Benutzer und Passwort, mit Vorlagen für bekannte Anbieter. „Verbindung prüfen“ und „Testmail senden“ probieren die Angaben im Formular aus, ohne zu speichern. Gespeichert (`mail_settings`, Migration 032) gelten sie sofort statt der .env; „Wieder die .env verwenden“ schaltet zurück. Das Passwort liegt verschlüsselt in der Datenbank (AES-256-GCM, `src/lib/secret-box.js`) mit dem Schlüssel `SETTINGS_KEY` aus der .env (mindestens 32 Zeichen). Ohne diesen Schlüssel lässt sich kein Passwort speichern; fehlt er später oder wird er geändert, zeigt die Seite einen Hinweis und das Passwort muss neu eingegeben werden. Der Ordner für `file` (`MAIL_DIR`) bleibt in der .env.
- Vorsicht beim Adressieren: nur einzelne, streng geprüfte Adressen (auch schon im Buchungsformular) und kein Datei- oder URL-Zugriff beim Zusammenbauen der Mail.

## Rechnungen

Modul `invoices` (optional, standardmäßig an, braucht `bookings` und `messages`). Menü *Rechnungen*.

- **Entsteht** mit der Bestätigung: direkte Buchung sofort, Anfrage oder Warteliste beim Bestätigen in der Verwaltung (Ereignisse `booking.created`, `booking.confirmed`). Nur bei Preis über 0 und ohne offene Preise. In der Buchung auch von Hand („Rechnung erstellen“).
- **Pflichtangaben:** Name und Absenderzeilen aus *Nachrichten → Absender und Layout*, UID-Nummer und IBAN aus *Rechnungen → Einstellungen*. Fehlt etwas, entsteht keine Rechnung (Hinweis in Liste und Buchung, Eintrag im Log).
- **Unveränderlich:** Empfänger, Absender, Bankverbindung und Positionen stehen als Abschrift in `invoices` und `invoice_items`; das PDF wird beim Ausstellen erzeugt und als private Datei gespeichert. Nummern lückenlos je Jahr (`INVOICE_NUMBER_PREFIX`, z. B. R-2026-00001), eigener Nummernkreis, gezogen in der Transaktion.
- **Storno:** Wird eine Buchung storniert, entsteht zu jeder gültigen Rechnung eine Storno-Rechnung (negative Beträge, Verweis aufs Original). Beim Stornieren lässt sich eine Stornogebühr (brutto, mit USt.-Satz) eintragen, dafür entsteht eine eigene Rechnung und die Zahlung der Buchung steht wieder auf „offen“. Alles in der Transaktion der Stornierung (Erweiterung `onCancel` der Buchungen). Eine Rechnung lässt sich auch allein stornieren (Korrektur) und neu erstellen.
- **Versand** als eigene Mail mit der Rechnung als Anhang: Vorlagen „Rechnung“ und „Storno-Rechnung“ im Modul `messages` (Platzhalter `{{rechnungsnummer}}`, `{{rechnungsbetrag}}`, `{{faellig_am}}`, `{{zahlungsinfo}}`). Richtet sich nach „Person per E-Mail benachrichtigen“; „Senden“ in der Buchung schickt eine Rechnung (nochmals).
- **Buchende** sehen ihre Rechnungen auf der Seite der Buchung (`/buchung/:token/rechnung/:id`).
- **Sprache:** Rechnung, Storno-Rechnung und Rechnung über eine Stornogebühr entstehen in der Sprache der Buchung (Texte, Datum, Beträge, Titel der Veranstaltung, Land des Empfängers); so bleibt auch das gespeicherte PDF. Der Zusatztext aus den Einstellungen und die Hinweise in der Verwaltung bleiben deutsch.
- **Export:** *Rechnungen → CSV für die Buchhaltung*, Zeitraum nach Rechnungsdatum, eine Zeile je Rechnung und Steuersatz (Semikolon, Dezimalkomma, UTF-8 für Excel).
- **Bereits bezahlt** (z. B. online beim Buchen): Die Rechnung vermerkt „bereits bezahlt am … per …“ statt der Bitte um Überweisung (`invoices.payment_note`); eine Stornogebühr wird mit der Zahlung verrechnet.
- Sonst wird an der Buchung bezahlt („Als bezahlt markieren“); Mahnungen und Anbindungen an BMD, DATEV oder SAP kommen später.

## Online-Zahlung

Modul `payments` (optional, standardmäßig an, braucht `bookings`), dazu je Anbieter ein eigenes Modul: `payments-stripe`, `payments-paypal`, `payments-mollie`, `payments-unzer` (standardmäßig aus). Menü *Zahlungen*.

- **Einstellung je Veranstaltung** (Termine erben oder weichen ab): *Bezahlung* = nur auf Rechnung, nur online, oder zur Wahl. Online gibt es nur bei direkter Buchung mit Preisen und wenn mindestens ein Anbieter eingerichtet und eingeschaltet ist.
- **Ablauf:** Wer online bezahlt, bekommt die Buchung im Status „Wartet auf Zahlung“; die Plätze sind `PAYMENT_HOLD_MINUTES` (Vorgabe 30) gehalten. Weiter geht es zur Bezahlseite des Anbieters. Mit der Zahlung ist die Buchung bestätigt (Mails „Buchung bestätigt“, Hinweis ans Team, Rechnung). Vorher gehen keine Mails hinaus.
- **Wenn etwas schiefgeht:** Abbruch oder Fehler führen zurück zur Seite der Buchung mit „Jetzt bezahlen“. Ohne Zahlung verfällt die Buchung nach der Haltezeit (Mail „Reservierung abgelaufen“ mit Link); über den Link lässt sie sich weiter bezahlen und wird bestätigt, wenn noch genug Plätze frei sind.
- **Sicherheit:** Rückkehr und Benachrichtigungen (Webhooks, `/zahlung/webhook/:anbieter`) gelten nie als Beweis; der Status wird immer beim Anbieter abgefragt, Betrag und Währung werden verglichen. Offene Zahlungen werden alle 5 Minuten nachgefragt (auch lokal ohne Webhook). Geht Geld nach Ablauf ein, wird die Buchung trotzdem bestätigt (notfalls Überbuchung); doppelt Bezahltes wird in der Buchung angezeigt.
- **Erstattung:** beim Stornieren wählbar (Vorgabe: bezahlt minus Stornogebühr) oder von Hand in der Buchung. Ausgeführt über die Warteschlange (Kanal `payment_refund`) mit Idempotenz-Schlüssel; ist alles erstattet, steht die Buchung auf „erstattet“.
- **Schlüssel** nur in `.env` (siehe `.env.example`), nie in der Datenbank: je Anbieter ein Satz für den Testbetrieb (`…_TEST`, Test-API bzw. Sandbox) und einer für den Produktivbetrieb (`…_LIVE`). Ältere Variablen ohne Zusatz gelten weiter für den Modus, zu dem der Schlüssel passt.
- **Test oder Produktiv** wird unter *Zahlungen* je Anbieter umgeschaltet (Vorgabe Test, gespeichert in `payment_provider_settings`). Produktiv geht nur mit Live-Schlüsseln. Jede Zahlung merkt sich ihren Modus (`payments.mode`), Abfrage und Erstattung nehmen immer dessen Schlüssel, auch nach dem Umschalten. Im Testmodus steht beim Anbieter im Buchungsformular „Testmodus, es wird nichts abgebucht“; Testzahlungen sind in den Listen markiert. *Zahlungen* zeigt außerdem je Anbieter die Webhook-Adresse.
- **Testzahlung:** eingebauter Anbieter ohne Geldfluss (Seite mit Bezahlen, Fehlschlagen, Abbrechen), nur solange `PUBLIC_URL` auf localhost zeigt oder `PAYMENT_TEST_PROVIDER=true`.
- **Anbieter:** Stripe (Checkout Sessions, Signatur des Webhooks mit `STRIPE_WEBHOOK_SECRET`), PayPal (Orders v2, Einzug bei der Rückkehr), Mollie (Payments API, Webhook automatisch außer bei localhost), Unzer (Payment Page v2). Alle vier sind ohne echte Testkonten gebaut und vor dem Einsatz im Testmodus durchzuspielen; Unzer besonders (Erstattung über *cancel* auf die Belastung).
- Ein neuer Anbieter ist ein Modul mit einem Adapter (`createCheckout`, `fetchStatus`, `refund`, optional `complete`, `webhookRef`), siehe `src/modules/payments/payments.service.js` und `provider-module.js`.

## Widgets (fremde Webseiten)

Modul `widgets` (optional). Andere Webseiten zeigen Liste, Veranstaltung und Buchung in einem Rahmen (iframe). Die Seiten im Rahmen sind die normalen öffentlichen Seiten im **Einbett-Modus** (`?embed=<Erscheinungsbild>&wid=<Kennung>&ws=list|event|booking`): ohne Kopfzeile, mit den Farben des Erscheinungsbilds. Links, Formulare und Weiterleitungen behalten die Parameter (`public/js/embed.js`, `res.redirect` im Modul). Fremde Ziele wie Zahlungsanbieter verlassen den Rahmen über eine Zwischenseite, weil Anbieter sich nicht im Rahmen öffnen lassen.

- **Einbau:** `<script src="https://…/widget.js" data-theme="standard" data-view="list"></script>`. Das Skript (`src/modules/widgets/widget-host.js`) setzt den Rahmen ein und passt seine Höhe an. Weitere Angaben: `data-event` (Slug), `data-occurrence`, `data-category`, `data-lang` (Sprache, nur aktive), `data-min-height`, `data-title`. Die Sprache bleibt auf allen Seiten im Rahmen erhalten; Buchungen aus dem Widget bekommen sie. Varianten im Generator (*Widgets › Einbaucode erstellen*): Skript von hier laden (empfohlen), Skript herunterladen und selbst ablegen (unsere Adresse steht fest in der Datei, aus `PUBLIC_URL`), oder nur ein iframe mit fester Höhe.
- **Meldungsformat v1** zwischen Rahmen und Seite: `{ ns: "vb-widget", v: 1, id, type, data: {…} }`. Arten: `ready`, `page` { path, title }, `height` { height }, `booked` { number, status }, `navigate-top` { url }. Neue Angaben kommen in `data`, neue Arten als neuer `type`. Unbekanntes wird auf beiden Seiten ignoriert, damit heruntergeladene Kopien des Skripts weiter funktionieren. Die Seite bekommt jede Meldung auch als DOM-Ereignis `vb-widget`, z. B. für eine Erfolgsmessung. Das Skript nimmt nur Meldungen von unserer Adresse und aus seinem eigenen Rahmen an.
- **Erscheinungsbilder** (`widget_themes`): Akzent-, Text- und Hintergrundfarbe (auch durchsichtig), hell, dunkel oder automatisch, Schrift (Systemschriften oder ein eigener Name), Größe, Ecken, Abstände, Darstellung der Liste (Karten, Liste, kompakt), Bilder, Überschrift und Einleitung. Umgesetzt als CSS-Variablen; Änderungen wirken sofort in allen Einbauten. Die Verwaltung zeigt eine Live-Vorschau vor dem Speichern (`wpreview`, nur mit Recht auf Widgets).
- **Einleitung der Liste** (Migration 039, `widget_settings.list_intro`, Übersetzungen in `widget_settings_translations`): formatierter Text je Sprache unter *Widgets*. Steht über der öffentlichen Liste und im Widget (je Erscheinungsbild abschaltbar) und kommt für eigene Frontends über `GET /api/config` → `texts.list_intro`. Fehlt eine Übersetzung, kommt der deutsche Text; leer heißt keine Einleitung.
- **Erlaubte Webseiten** (`widget_settings`): Nur dort darf der Browser das Widget zeigen (`Content-Security-Policy: frame-ancestors`). Leer heißt überall. Alle anderen Seiten der App, auch die Verwaltung, dürfen nur von der eigenen Seite eingebettet werden (`frame-ancestors 'self'`, `X-Frame-Options`, in `src/app.js`).
- **Rückkehr nach der Zahlung:** Das Skript gibt die Adresse der fremden Seite mit (`wret`, geprüft gegen die erlaubten Webseiten; bei leerer Liste nur https). Geht es aus dem Widget zum Zahlungsanbieter, merkt sich der Server diese Seite zur Buchung (`widget_returns`, Migration 031, 3 Stunden). Die Rückkehr vom Anbieter (`/buchung/:token/zahlung/:id`, ganzes Fenster) leitet dann statt auf unsere Buchungsseite auf die fremde Seite mit `?vbw=<Einmal-Code>` (30 Minuten, einmal einlösbar, nur als Hash gespeichert). Das Skript öffnet damit `/widget/zurueck/<Code>`, also die Buchung im Widget, und entfernt den Code aus der Adresszeile. Ungültige oder benutzte Codes führen zur Liste. Der Hintergrundauftrag `widget-returns` räumt stündlich auf. Ohne Skript (nur iframe) bleibt es bei unserer Buchungsseite im ganzen Fenster.
- **Grenzen:** Webschriften der fremden Seite sind im Rahmen nicht verfügbar. Die Liste filtert nur nach Kategorien. Später möglich: Kalenderansicht, Darstellung direkt in der Seite ohne Rahmen (siehe Projektnotizen).
