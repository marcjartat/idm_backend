# Konzept: Aufträge, Produkte und Warenkorb

Stand 29.12.2026. Die Grundfragen sind entschieden (Kapitel 12). Gebaut sind die Schritte 1 bis 4.

## 1. Ziel

Termine, Räume und Produkte sollen sich einzeln oder gemeinsam verkaufen lassen, direkt oder auf Anfrage. Jede Installation schaltet nur ein, was sie braucht, und sieht auch nur das.

Drei Grundsätze:

1. **Ein Geldweg für alles.** Rechnung, Zahlung und Gutschein gibt es einmal, nicht je Angebotsart.
2. **Jedes Modul kennt nur seine Sache.** Die Raumbuchung weiß, ob ein Saal frei ist. Sie weiß nichts von Produkten oder vom Bezahlen.
3. **Einmal einstellen, nur Ausnahmen ändern.** Die „Art zu buchen“ sieht überall gleich aus und vererbt sich.

## 2. Wo wir heute stehen

| Was | Befund |
|---|---|
| Rechnungen, Zahlungen, Gutschein-Buchungen | verweisen in der Datenbank fest auf eine Terminbuchung |
| Raumanfragen | eigene Tabelle mit Richtpreis, ohne Rechnung und Zahlung |
| Nachrichten | brauchen das Modul Buchungen. **Wer nur Räume vermietet und Buchungen ausschaltet, verschickt keine Mails**, auch keine zu Raumanfragen |
| Preise | schon allgemein gebaut: Ein Modul meldet ein „Preisziel“ an. Räume und Produkte können dazukommen |
| Buchungsart | an Veranstaltung und Termin, mit Vererbung. Gutes Vorbild, aber nur für Termine |
| Erweiterungen der Buchung | bewährtes Muster (Voraussetzungen, Fragen, Rechnungen), das wir übernehmen |

## 3. Der Auftrag

Der Auftrag ist die Klammer. Er gehört wie Orte und Dateien zum Kern, ist also immer da. Sichtbar wird er erst, wenn es etwas zu verkaufen gibt.

```
Auftrag             Kunde, Rechnungsadresse, Sprache, Gutschein, Zahlungen
 └ Position         eine Sache: Terminbuchung, Raummiete oder Produkt
    ├ Preiszeilen   z. B. „2 × Partner“, „1 × Standard“, je mit Steuersatz
    └ Zusätze       weitere Positionen, die zu dieser gehören
```

**Wer weiß was?** Jede Angabe steht nur an einer Stelle:

| Angabe | Steht bei |
|---|---|
| Kunde, Summe, Zahlungen, Gutschein | Auftrag |
| Plätze, Teilnehmende, Warteliste | Terminbuchung |
| Raum und Zeitraum | Raumbuchung |
| Menge, Lager, Übergabe | Produkte |
| Ob eine Position offen, fest oder storniert ist | beim jeweiligen Modul, der Auftrag fragt dort nach |

Einen eigenen Gesamtstatus speichert der Auftrag nicht. „Teilweise bestätigt“ ergibt sich aus den Positionen, „bezahlt“ aus den Zahlungen. So kann nichts auseinanderlaufen.

### Was ein Modul mitbringt, um verkaufen zu können

Jede Positionsart meldet sich beim Auftrag an und beantwortet dieselben Fragen:

| Frage | Beispiel Raum |
|---|---|
| Was ist das? (Name, Zeitraum, Details) | Festsaal, 12.–13. März |
| Was kostet es? | 2 Tage zu je 5.000 € |
| Geht das direkt oder nur auf Anfrage? | auf Anfrage |
| Ist es verfügbar? Dann kurz festhalten | Zeitraum frei, 30 Minuten gehalten |
| Festmachen, freigeben, stornieren | Raum belegt oder wieder frei |

Ein neues Modul, etwa Verleih oder Übernachtung, muss nur diese Fragen beantworten. Bezahlung, Rechnung, Mails und Gutscheine bekommt es dann ohne eigenen Code.

## 4. Module

### Übersicht

| Modul | Neu? | Braucht | Aufgabe |
|---|---|---|---|
| **Aufträge** | neu, Kern | – | Klammer, Kundendaten, Summen |
| Buchungen | angepasst | – | Termine verkaufen |
| Raumbuchung | angepasst | – | Räume vermieten |
| **Produkte** | neu | – | Waren, Leihgegenstände, Dienstleistungen, Zusätze |
| **Warenkorb** | neu | – | mehrere Hauptpositionen in einem Auftrag |
| Rechnungen | angepasst | Nachrichten | statt Buchungen nun Aufträge |
| Online-Zahlung | angepasst | – | statt Buchungen nun Aufträge |
| Gutscheine | angepasst | – | einlösen für alles, später auch verkaufen |
| Nachrichten | angepasst | – | unabhängig von Buchungen |
| **Freie Uhrzeiten** | neu, später | Buchungen | Slots statt fester Termine |
| **Versand** | neu, später | Produkte | Lieferadresse, Versandkosten |
| **Sitzplätze** | neu, später | Buchungen, Raumpläne | Tisch- und Sitzplatzwahl |

Preise, Voraussetzungen, Buchungsfragen, Anreden, Check-in, Berichte und Kalender bleiben eigene Module. Preise und Berichte bekommen Räume und Produkte als weitere Ziele. Die übrigen gelten weiter nur für Termine.

### Typische Zusammenstellungen

| Kunde | Eingeschaltet |
|---|---|
| Schulungsanbieter (wie heute) | Buchungen, Rechnungen |
| Schulung mit Verpflegung | dazu Produkte |
| Kongresshaus | Raumbuchung, Raumpläne, Produkte, Rechnungen |
| Ballveranstalter | Buchungen, Online-Zahlung, Check-in, Sitzplätze |
| Shop | Produkte, Warenkorb, Online-Zahlung, Versand |
| Alles zusammen | alle Module |

### Was beim Ausschalten passiert

- Daten bleiben erhalten, wie bisher.
- Offene Aufträge bleiben lesbar. Eine Position aus einem ausgeschalteten Modul zeigt Name und Preis, lässt sich aber nicht mehr bearbeiten.
- Ist noch etwas offen, kommt vor dem Ausschalten eine Warnung mit der Anzahl.

### Rechte

Der neue Bereich „Aufträge“ zeigt Kunde, Summen und Zahlungen. Einzelheiten einer Position sieht nur, wer das Recht für deren Bereich hat. Wer heute „Buchungen“ darf, bekommt „Aufträge“ bei der Umstellung in derselben Stufe dazu.

## 5. Die gemeinsame „Art zu buchen“

Der heutige Abschnitt an der Veranstaltung wird zum gemeinsamen Baustein:

| Einstellung | Termin | Raum | Produkt |
|---|:-:|:-:|:-:|
| Direkt, auf Anfrage, externes System, gar nicht | ✓ | ✓ | ✓ |
| Rechnung, online oder beides | ✓ | ✓ | ✓ |
| Höchstmenge je Auftrag | ✓ | – | ✓ |
| Selbst ändern und stornieren, mit Frist | ✓ | ✓ | ✓ |
| Preis fest bei Anfrage oder Zusage | ✓ | ✓ | ✓ |
| Teilnehmende, Ticket, Anrede und Firma | ✓ | – | – |
| Mindestdauer, Vorlauf, Pufferzeit, buchbare Zeiten | – | ✓ | – |

**Vererbung:** Veranstaltung → Termin, Standort → Stockwerk → Raum, Produktgruppe → Produkt.

**Damit es übersichtlich bleibt:** Es erscheinen nur Felder, die zur gewählten Art passen. Geerbte Werte stehen grau daneben. Ohne Einstellung ist ein Raum wie heute „auf Anfrage“.

### Räume direkt buchen

Heute sind Konflikte nur Hinweise, und das Team entscheidet. Bei der Direktbuchung entscheidet niemand mit, also braucht es klare Regeln:

| Situation | Folge für Kunden |
|---|---|
| Raum schon belegt oder gesperrt | nicht buchbar |
| Buchung würde einem anderen Mieter den Zugang abschneiden | aus „direkt“ wird „auf Anfrage“ |
| Lauter Nachbarraum gleichzeitig belegt | aus „direkt“ wird „auf Anfrage“ |

Im Zweifel fragt das System also das Team. Für das Team selbst bleiben es Hinweise.

## 6. Produkte und Zusätze

### Drei Arten

| Art | Verfügbarkeit | Beispiel |
|---|---|---|
| Ware | Bestand sinkt beim Verkauf | Buch, Skript |
| Leihgegenstand | Anzahl je Zeitraum, danach wieder frei | 5 Beamer |
| Dienstleistung | unbegrenzt oder Höchstzahl | Technikbetreuung, Mittagessen |

Ein Produkt hat Namen, Text, Bilder, Gruppe, Übersetzungen, Preise und eine Art zu buchen. Varianten wie Größe oder Farbe kommen später als Unterprodukte mit eigenem Bestand dazu.

### Als Zusatz anbieten

Zusätze werden an Veranstaltung, Termin, Ort oder Raum zugewiesen und vererben sich wie oben. Je Zuweisung ist einstellbar:

- **Wie:** frei wählbar, vorausgewählt oder verpflichtend (z. B. Endreinigung)
- **Für wen:** einmal je Buchung oder je Person zur Wahl (z. B. Menü)
- **Bis wann:** z. B. Catering bis 7 Tage vorher

### Regeln für Zusätze

1. Ein Zusatz folgt seiner Hauptsache: Ist der Saal nur angefragt, ist es der Beamer auch.
2. Ein Zusatz nur „auf Anfrage“ zu einer direkt buchbaren Sache bleibt allein offen. Die Hauptsache ist trotzdem fest.
3. Wird die Hauptsache storniert, fallen die Zusätze weg.
4. Wird eine Person storniert, fallen ihre persönlichen Zusätze weg.

### Pakete

Eine Tagungspauschale ist eine Position mit enthaltenen Zusätzen zum Gesamtpreis. Enthält sie verschiedene Steuersätze, muss der Preis für die Rechnung aufgeteilt werden. Deshalb erst nach den einfachen Zusätzen.

## 7. Warenkorb und Kasse

**Der Warenkorb liegt im Browser**, nicht im Backend. Das Backend prüft ihn auf Anfrage und liefert Preise, Verfügbarkeit und Hinweise. Vorteile: keine verwaisten Körbe, keine Personendaten vor dem Absenden, und Widgets können es genauso nutzen. Nachteil: Der Korb wandert nicht vom Handy auf den PC.

**Reserviert wird erst beim Absenden.** Dann entweder alles oder nichts: Ist der letzte Platz inzwischen weg, sagt die Kasse genau, bei welcher Position.

### Gemischter Warenkorb

Beispiel: Seminar für 300 € direkt, Festsaal für 5.000 € auf Anfrage.

1. Der Kunde sendet einen Auftrag ab und zahlt 300 €. Das Seminar ist fest.
2. Eine Mail zeigt beides: „gebucht“ und „in Prüfung“.
3. Das Team sagt den Saal zu.
4. Der Kunde bekommt je nach Einstellung einen Zahlungslink oder eine Rechnung über 5.000 € (Einzelheiten unten).
5. Bei einer Absage bleibt das Seminar unberührt.

Fällig ist immer: Summe der festen Positionen minus Zahlungen plus Erstattungen. Diese eine Formel deckt auch Teilstorno und Restzahlung ab.

### Bezahlung im gemischten Warenkorb

**Grundsatz: Bezahlt wird nur, was fest ist.** Die Kasse zeigt zwei getrennte Summen:

> **Heute zu zahlen:** Seminar, 300 €
> **Erst nach Zusage:** Festsaal, voraussichtlich 5.000 €. Unverbindlich, Sie zahlen jetzt nichts dafür.

| Zahlungsart | Sofort | Nach der Zusage |
|---|---|---|
| Online | 300 € beim Absenden, erst damit ist das Seminar fest | Mail mit Zahlungslink und Frist, z. B. 7 Tage |
| Rechnung | Rechnung über 300 € | eigene Rechnung über 5.000 € |

**Regeln**

1. **Die Zahlungsart wird je Teil gewählt.** Was für den Saal erlaubt ist, entscheidet sich erst nach der Zusage. Das Seminar kann also online und der Saal auf Rechnung bezahlt werden.
2. **Mehrere feste Positionen, verschiedene Einstellungen:** Angeboten wird, was für alle erlaubt ist. Gibt es nichts Gemeinsames, wird online bezahlt.
3. **Während der Zahlungsfrist ist der Saal reserviert.** Vor Ablauf kommt eine Erinnerung. Danach gibt das System ihn nicht von selbst frei, sondern meldet es dem Team.
4. **Jede Zahlung merkt sich, für welche Positionen sie war.** Bei einem Storno geht das Geld über genau diese Zahlung zurück.
5. **Wertgutscheine** decken zuerst den heutigen Betrag. Ein Rest bleibt auf dem Gutschein und lässt sich beim zweiten Teil wieder einlösen.
6. **Zusätze** werden mit ihrer Hauptsache bezahlt, der Beamer also erst mit dem Saal.

**Verworfen**

| Möglichkeit | Warum nicht |
|---|---|
| Alles sofort zahlen, bei Absage erstatten | viel fremdes Geld für etwas Ungewisses, dazu Gebühren |
| Betrag auf der Karte nur reservieren | hält meist nur einige Tage und geht nicht bei jeder Zahlungsart |
| Alles erst nach der Zusage zahlen | das Seminar wäre nicht fest |

**Wenn das Seminar ohne den Saal sinnlos ist:** Die Kasse weist vor dem Absenden darauf hin, dass das Seminar auch bei einer Absage gebucht bleibt. Wer beides nur zusammen will, fragt den Saal zuerst allein an.

### Rechnungen und Gutscheine

**Rechnungen:** Abgerechnet wird, was fest und noch nicht verrechnet ist. Ein Auftrag kann daher mehrere Rechnungen haben. Jede Position trägt ihren eigenen Leistungszeitraum.

**Rabattcodes** gelten nur für passende Positionen. Mindestwerte zählen nur direkt gebuchte Positionen.

## 8. Freie Uhrzeiten

An der Veranstaltung kommt die Wahl dazu: **feste Termine** oder **freie Uhrzeiten**. Bei freien Uhrzeiten gibt man Dauer, buchbare Zeiten, Pausen, Vorlauf, Personen je Slot und bei Bedarf Referent:in und Raum an.

Freie Slots werden berechnet, nicht gespeichert. Bucht jemand, entsteht im Hintergrund ein normaler Termin mit Kapazität. Buchung, Belegung, Kalender und Storno arbeiten damit weiter. Er ist als Slot gekennzeichnet und erscheint nicht in öffentlichen Terminlisten. Mit mehreren Personen je Slot deckt das auch Einlass mit Zeitfenster ab.

Die buchbaren Zeiten (Wochenplan, Ausnahmen, Feiertage) werden ein gemeinsamer Baustein, den auch die Direktbuchung von Räumen nutzt.

## 9. Umstellung ohne Bruch

- **Aus jeder Buchung wird ein Auftrag mit derselben ID, Nummer und demselben Link.** Mails, Tickets, Zahlungen und Rechnungen von früher funktionieren weiter. Raumanfragen genauso.
- **Die bisherige API bleibt.** Eine einzelne Buchung oder Raumanfrage geht wie heute. Neu kommen dazu: Warenkorb prüfen, Auftrag absenden, Auftrag abrufen.
- **Bestehende Mailvorlagen bleiben** für Aufträge mit nur einer Buchung. Für gemischte Aufträge gibt es neue mit einer Liste der Positionen, damit eine Mail kommt statt drei.
- **Vor dem Umstellen live:** Datenbank sichern. Nach dem Umstellen müssen Summen, offene Beträge und Rechnungsexport gleich sein wie vorher.

## 10. Bauschritte

Jeder Schritt ist für sich lauffähig und wird einzeln übernommen.

| | Schritt | Fertig, wenn |
|---|---|---|
| **1** | Aufträge im Kern, bestehende Buchungen übernehmen | alles wie vorher aussieht und die Summen gleich sind |
| **2** | Rechnung, Zahlung, Gutscheine und Nachrichten auf Aufträge umhängen | sie nicht mehr von Buchungen abhängen und eine Installation nur mit Räumen Mails verschickt |
| **3** | Räume: gemeinsame Art zu buchen, Preise, Rechnung, Zahlung, Direktbuchung | ein Saal online gebucht und bezahlt werden kann |
| **4** | Produkte als Zusatz zu Terminen und Räumen | Seminar mit Mittagessen und Saal mit Beamer gehen |
| **5** | Produkte einzeln, Warenkorb und gemischte Aufträge | das Beispiel aus Kapitel 7 durchläuft |
| **6** | Freie Uhrzeiten | ein Beratungstermin buchbar ist |
| **7** | Versand, Pakete, Sitzplätze, Verkauf von Gutscheinen | nach Bedarf, unabhängig voneinander |

**Stand Schritt 1:** Buchungen sind umgestellt, für Redaktion und Kunden sieht alles aus wie vorher. Raumanfragen werden in Schritt 3 zu Aufträgen. Dann kommen auch der Menüpunkt „Aufträge“, dessen Rechte und der eigene Nummernkreis. Bis dahin zählen neue Buchungen mit ihrer bisherigen Nummer weiter.

**Stand Schritt 2:** Rechnungen, Online-Zahlung, Gutscheine und Nachrichten hängen am Auftrag und laufen auch ohne das Buchungsmodul. Eine Installation nur mit Räumen verschickt ihre Mails. Für bestehende Kunden ändert sich nichts Sichtbares.

**Stand Schritt 3:** Räume sind Aufträge, mit Art zu buchen (vom Standort bis zum Raum vererbt), Direktbuchung, Rechnung, Online-Zahlung und Storno durch den Kunden. Der Menüpunkt „Aufträge“ zeigt Termine und Räume gemeinsam, neue Nummern beginnen mit `A-`. Die Ansicht „Aufträge“ hat nur die Stufe „ansehen“; bearbeitet wird mit dem Recht des jeweiligen Bereichs. Bewusst nicht dabei: Gutscheine und externe Systeme für Räume, Stornogebühren beim Selbststorno, Zahlungserinnerungen.

**Preise für Räume:** Räume und Kombinationen haben Preislisten aus dem Modul „Preise“ mit Preisgruppen, Steuersatz je Zeile und Bedingungen (Wochentag, Uhrzeit, Dauer, Saison, Frühbucher). Die Berechnung für frei gewählte Zeiträume liegt allgemein im Modul „Preise“ und ist für Schritt 6 (freie Uhrzeiten) wiederverwendbar. Preisgruppen gelten je Buchung und werden nicht geprüft.

Offen für die nächsten Schritte:
- **Räume und Termine:** Wer im Backend einen Termin in einen direkt gebuchten Raum legt, bekommt wie bisher nur einen Hinweis.
- **Schritt 4, gebaut:** Zusätze zu Terminen und Räumen. Noch nicht dabei: Pakete mit Gesamtpreis, Varianten, „eines aus einer Gruppe“, Einstellungen je Produktgruppe und Ändern der Zusätze durch die Buchenden. Kommt nach der Zahlung etwas Kostenpflichtiges dazu, braucht es eine zweite Zahlung je Auftrag; das kommt mit Schritt 5.
- **Schritt 5:** Vorlagen „Rechnung“ und „Storno-Rechnung“ sprechen von „Ihrer Buchung“ und „am {{termin}}“. Für Aufträge ohne Termin (Produkte) braucht es einen passenden Text.
- **Schritt 5:** Eine von mehreren Positionen stornieren, mit neuer Rechnung über den Rest, sowie mehrere Zahlungen je Auftrag. Die Datenbank ist vorbereitet, die Abläufe gibt es noch nicht.

**Größtes Risiko** sind die Schritte 1 und 2, weil sie den Geldweg berühren, ohne dass man etwas Neues sieht. Dafür wird danach jeder weitere Schritt deutlich kleiner.

## 11. Probe an den Anwendungsfällen

| Fall | Abgedeckt durch | Ab Schritt |
|---|---|:-:|
| Schulung, Seminar | Buchungen | heute |
| Tickets ohne Platzwahl | Buchungen, Ticket, Check-in | heute |
| Raum auf Anfrage | Raumbuchung | heute |
| Raum direkt, mit Zahlung | dazu Art zu buchen, Zahlung | 3 |
| Raum oder Termin mit Zusätzen | dazu Produkte | 4 |
| Verleih | Produkte (Leihgegenstand) | 5 |
| Shop mit Abholung | Produkte, Warenkorb | 5 |
| Kombinationen | Warenkorb | 5 |
| Friseur, Beratung, Zeitfenster | Freie Uhrzeiten | 6 |
| Shop mit Versand | Versand | 7 |
| Ball oder Kino mit Platzwahl | Sitzplätze | 7 |
| Tagungspauschale | Pakete | 7 |

**Vorgesehen, aber nicht eingeplant:** Anzahlung und Kaution (mehrere Zahlungen je Auftrag sind möglich), Angebote für Firmen, Mehrfachkarten, Mitgliedschaft, Übernachtung.

**Bewusst nicht:** mehrere Verkäufer, Hotelportale, volle Lagerlogistik.

## 12. Entschieden am 28.12.2026

| Frage | Entscheidung |
|---|---|
| Gemischter Warenkorb | Direktes ist sofort fest, Angefragtes läuft getrennt weiter |
| Mails | eine gemeinsame je Auftrag mit allen Positionen |
| Nummern | Aufträge bekommen einen eigenen Nummernkreis, alte Nummern bleiben |
| Warenkorb auf mehreren Geräten | vorerst nicht |
| Versand | nicht zum Start, zuerst Abholung und Ausgabe vor Ort |

**Vorschlag, noch zu bestätigen:** die Bezahlung im gemischten Warenkorb (Kapitel 7). Wird erst mit Schritt 5 gebaut. Schritt 2 sieht aber schon mehrere Zahlungen je Auftrag und ihre Zuordnung zu Positionen vor.

**Rechtlich vor dem Shop-Start klären** (Steuerberatung, Rechtsberatung): Rücktrittsrecht bei Waren, Steueraufteilung bei Paketen und Registrierkasse beim Verkauf vor Ort gegen Bargeld.
