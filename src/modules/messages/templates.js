// Mitgelieferte Vorlagen und Platzhalter. Der Kunde ändert Betreff, Text, PDF-Anhang und ob die
// Nachricht verschickt wird; „Zurücksetzen“ stellt den Text hier wieder her.
//
// recipient: booker = buchende Person, staff = Adresse fürs Team (Einstellungen), participant = teilnehmende Person
// module: Modul, zu dem die Vorlage gehört; ist es aus, fehlt sie (hier alle außer denen zur Rechnung: bookings)
// requires: weiteres Modul (Name) oder Funktion → true, wenn die Vorlage gilt
// pdf: 'invoice' = als Anhang die Rechnung(en) statt der Buchungsbestätigung; nur über das Modul invoices
// when: wann die Nachricht ausgelöst wird (Anzeige in der Verwaltung)

const TEMPLATES = [
  {
    key: 'booking_confirmed', label: 'Buchung bestätigt', recipient: 'booker', attachPdf: true,
    when: 'Direkt gebucht, oder eine eingegangene bzw. offene Buchung wird in der Verwaltung bestätigt bzw. freigegeben.',
    subject: 'Ihre Buchung {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>vielen Dank für Ihre Buchung. Hiermit bestätigen wir Ihre Teilnahme:</p>
<p><b>{{veranstaltung}}</b><br>{{termin}}<br>{{ort}}</p>
<p>{{zeiten}}</p>
<p>{{teilnehmende}}</p>
<p>{{positionen}}</p>
<p>{{zahlung}}</p>
<p>Die Buchungsbestätigung finden Sie auch im Anhang. Ihre Buchung können Sie jederzeit hier ansehen: {{link}}</p>
<p>Wir freuen uns auf Sie!</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'booking_received', label: 'Buchung eingegangen (Freigabe notwendig)', recipient: 'booker', attachPdf: false,
    when: 'Direkt gebucht, die Veranstaltung verlangt aber eine Freigabe. Nach der Freigabe folgt „Buchung bestätigt“.',
    subject: 'Ihre Buchung {{buchungsnummer}} ist eingegangen: {{veranstaltung}}',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>vielen Dank für Ihre Buchung zu <b>{{veranstaltung}}</b> am {{termin}}. Ihre Buchung ist bei uns eingegangen, die Plätze sind für Sie reserviert. Wir prüfen sie und bestätigen sie so bald wie möglich; erst mit unserer Bestätigung ist die Buchung fix.</p>
<p>{{teilnehmende}}</p>
<p>{{positionen}}</p>
<p>Ihre Buchung können Sie hier ansehen: {{link}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'request_received', label: 'Anfrage eingegangen', recipient: 'booker', attachPdf: false,
    when: 'Eine Anfrage wurde gesendet (Buchungsart „Nur Anfrage“).',
    subject: 'Ihre Anfrage {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>vielen Dank für Ihre Anfrage zu <b>{{veranstaltung}}</b> am {{termin}}. Wir prüfen sie und melden uns so bald wie möglich. Erst mit unserer Bestätigung ist der Platz fix.</p>
<p>{{teilnehmende}}</p>
<p>Ihre Anfrage können Sie hier ansehen: {{link}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'event_request_received', label: 'Anfrage ohne Termin eingegangen', recipient: 'booker', attachPdf: false,
    when: 'Eine Veranstaltung wurde ohne Termin angefragt (Einstellung „Anfragen ohne Termin möglich“).',
    subject: 'Ihre Anfrage {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>vielen Dank für Ihre Anfrage zu <b>{{veranstaltung}}</b> für {{anzahl}} Person(en). Wir melden uns mit einem Terminvorschlag. Erst mit unserer Bestätigung ist der Platz fix.</p>
<p>Ihre Anfrage können Sie hier ansehen: {{link}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'waitlisted', label: 'Auf der Warteliste', recipient: 'booker', attachPdf: false,
    when: 'Der Termin war ausgebucht, die Buchung steht auf der Warteliste.',
    subject: 'Warteliste: {{veranstaltung}} ({{buchungsnummer}})',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>der Termin <b>{{veranstaltung}}</b> am {{termin}} ist derzeit ausgebucht. Sie stehen auf der Warteliste. Sobald ein Platz frei wird, melden wir uns.</p>
<p>Ihre Buchung: {{link}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'request_confirmed', label: 'Anfrage bzw. Warteliste bestätigt', recipient: 'booker', attachPdf: true,
    when: 'Eine Anfrage oder ein Platz auf der Warteliste wird in der Verwaltung bestätigt.',
    subject: 'Bestätigt: {{veranstaltung}} ({{buchungsnummer}})',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>gute Nachricht: Wir bestätigen Ihre Teilnahme an <b>{{veranstaltung}}</b>.</p>
<p>{{termin}}<br>{{ort}}</p>
<p>{{zeiten}}</p>
<p>{{teilnehmende}}</p>
<p>{{positionen}}</p>
<p>{{zahlung}}</p>
<p>Die Bestätigung finden Sie auch im Anhang. Ihre Buchung: {{link}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'request_declined', label: 'Anfrage abgelehnt', recipient: 'booker', attachPdf: false,
    when: 'Eine Anfrage oder ein Platz auf der Warteliste wird abgelehnt (eingegangene Buchungen: „Buchung nicht freigegeben“).',
    subject: 'Ihre Anfrage {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>leider können wir Ihre Anfrage zu <b>{{veranstaltung}}</b> am {{termin}} nicht bestätigen. Gerne beraten wir Sie zu anderen Terminen.</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'booking_declined', label: 'Buchung nicht freigegeben', recipient: 'booker', attachPdf: false,
    when: 'Eine eingegangene Buchung (Freigabe notwendig) wird abgelehnt.',
    subject: 'Ihre Buchung {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>leider können wir Ihre Buchung zu <b>{{veranstaltung}}</b> am {{termin}} nicht bestätigen. Gerne beraten wir Sie zu anderen Terminen.</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'booking_cancelled', label: 'Buchung storniert', recipient: 'booker', attachPdf: false,
    when: 'Eine Buchung wird in der Verwaltung storniert.',
    subject: 'Stornierung {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>Ihre Buchung {{buchungsnummer}} für <b>{{veranstaltung}}</b> am {{termin}} ist storniert.</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'occurrence_cancelled', label: 'Termin abgesagt', recipient: 'booker', attachPdf: false,
    when: 'Ein Termin wird abgesagt und seine Buchungen werden dabei storniert (statt „Buchung storniert“).',
    subject: 'Termin abgesagt: {{veranstaltung}}, {{termin}}',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>leider müssen wir den Termin <b>{{veranstaltung}}</b> am {{termin}} absagen. Ihre Buchung bzw. Anfrage {{buchungsnummer}} haben wir deshalb storniert, Sie müssen nichts weiter tun.</p>
<p>{{erstattung}}</p>
<p>Wir bitten um Ihr Verständnis und beraten Sie gerne zu anderen Terminen.</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'booking_changed', label: 'Buchung geändert', recipient: 'booker', attachPdf: true,
    when: 'Eine Person wurde geändert, ausgetauscht oder einzeln storniert (von der buchenden Person über den Link oder in der Verwaltung).',
    subject: 'Änderung Ihrer Buchung {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>Ihre Buchung {{buchungsnummer}} für <b>{{veranstaltung}}</b> am {{termin}} wurde geändert:</p>
<p>{{aenderung}}</p>
<p>{{teilnehmende}}</p>
<p>{{positionen}}</p>
<p>Die aktuelle Buchungsbestätigung finden Sie im Anhang. Ihre Buchung: {{link}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'proof_rejected', label: 'Nachweis abgelehnt', recipient: 'booker', attachPdf: false, requires: 'requirements',
    when: 'Ein Nachweis wird in der Verwaltung abgelehnt.',
    subject: 'Nachweis für {{veranstaltung}} bitte erneut einreichen',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>den Nachweis „{{nachweis}}“ für {{person}} konnten wir leider nicht annehmen:</p>
<p><i>{{grund}}</i></p>
<p>Bitte reichen Sie ihn über diesen Link erneut ein: {{link}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'proof_reminder', label: 'Erinnerung: Nachweise fehlen', recipient: 'booker', attachPdf: false, requires: 'requirements',
    when: 'Einmal, wenn eine Frist für Nachweise näher rückt (Tage vorher: siehe Einstellungen).',
    subject: 'Erinnerung: Nachweise für {{veranstaltung}}',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>für Ihre Buchung zu <b>{{veranstaltung}}</b> am {{termin}} fehlen uns noch diese Nachweise:</p>
<p>{{nachweise}}</p>
<p>Bitte reichen Sie sie über diesen Link ein: {{link}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'invoice', label: 'Rechnung', recipient: 'booker', attachPdf: true, pdf: 'invoice', requires: 'invoices',
    when: 'Eine Rechnung wurde erstellt (bei der Bestätigung oder von Hand). PDF anhängen = die Rechnung.',
    subject: 'Rechnung {{rechnungsnummer}}: {{veranstaltung}}',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>anbei erhalten Sie die Rechnung {{rechnungsnummer}} zu Ihrer Buchung {{buchungsnummer}} für <b>{{veranstaltung}}</b> am {{termin}}.</p>
<p>{{zahlungsinfo}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'invoice_cancellation', label: 'Storno-Rechnung', recipient: 'booker', attachPdf: true, pdf: 'invoice', requires: 'invoices',
    when: 'Eine Rechnung wurde storniert, z. B. weil die Buchung storniert wurde. Im Anhang auch die Rechnung über eine Stornogebühr.',
    subject: 'Storno-Rechnung {{rechnungsnummer}}: {{veranstaltung}}',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>anbei erhalten Sie die Storno-Rechnung {{rechnungsnummer}} zu Ihrer Buchung {{buchungsnummer}} für <b>{{veranstaltung}}</b>.</p>
<p>{{zahlungsinfo}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'payment_expired', label: 'Reservierung abgelaufen (nicht bezahlt)', recipient: 'booker', attachPdf: false, requires: 'payments',
    when: 'Online-Zahlung gewählt, aber innerhalb der Haltezeit nicht bezahlt. Die Plätze sind wieder frei.',
    subject: 'Ihre Reservierung {{buchungsnummer}} ist abgelaufen',
    body: `<p>Guten Tag {{vorname}} {{nachname}},</p>
<p>für Ihre Buchung {{buchungsnummer}} zu <b>{{veranstaltung}}</b> am {{termin}} ist keine Zahlung eingegangen. Die reservierten Plätze haben wir daher wieder freigegeben.</p>
<p>Möchten Sie trotzdem teilnehmen? Über diesen Link können Sie noch bezahlen. Sind genug Plätze frei, ist Ihre Buchung damit bestätigt: {{link}}</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'participant_ticket', label: 'Ticket für Teilnehmende', recipient: 'participant', attachPdf: true,
    requires: () => require('../../lib/codes').actionsFor('booking_ticket').length > 0,
    when: 'Mit der Bestätigung an jede teilnehmende Person mit E-Mail-Adresse, wenn an der Buchungsart „Ticket per Mail an jede teilnehmende Person“ gewählt ist (nicht an die buchende Person selbst). Auch, wenn eine andere Person eingetragen wird.',
    subject: 'Ihr Ticket: {{veranstaltung}}, {{termin}}',
    body: `<p>Guten Tag {{teilnehmer_vorname}} {{teilnehmer_nachname}},</p>
<p>{{vorname}} {{nachname}} {{firma}} hat Sie angemeldet. Ihre Teilnahme ist bestätigt:</p>
<p><b>{{veranstaltung}}</b><br>{{termin}}<br>{{ort}}</p>
<p>{{zeiten}}</p>
<p>Bitte zeigen Sie diesen QR-Code beim Check-in vor (ausgedruckt oder am Handy):</p>
<p>{{ticket}}</p>
<p>Wir freuen uns auf Sie!</p>
<p>Freundliche Grüße<br>{{absender}}</p>`,
  },
  {
    key: 'staff_new_booking', label: 'Hinweis ans Team: neue Buchung', recipient: 'staff', attachPdf: false,
    when: 'Jede neue Buchung oder Anfrage, an die Team-Adresse aus den Einstellungen. Bei Online-Zahlung erst, wenn bezahlt ist.',
    subject: '{{status}}: {{buchungsnummer}} – {{veranstaltung}}',
    body: `<p>Neu: <b>{{status}}</b> {{buchungsnummer}}</p>
<p>{{veranstaltung}}, {{termin}}</p>
<p>Gebucht von {{vorname}} {{nachname}} {{firma}} ({{email}}), Anzahl: {{anzahl}}, Summe: {{summe}}</p>
<p>In der Verwaltung: {{link_verwaltung}}</p>`,
  },
  {
    key: 'staff_booking_changed', label: 'Hinweis ans Team: von Buchenden geändert', recipient: 'staff', attachPdf: false,
    when: 'Die buchende Person hat über den Link ihrer Buchung etwas geändert, eine Person oder die ganze Buchung storniert.',
    subject: 'Geändert von Buchenden: {{buchungsnummer}} – {{veranstaltung}}',
    body: `<p>{{vorname}} {{nachname}} {{firma}} ({{email}}) hat die Buchung {{buchungsnummer}} geändert:</p>
<p>{{aenderung}}</p>
<p>{{veranstaltung}}, {{termin}} · Status: {{status}}, Anzahl: {{anzahl}}, Summe: {{summe}}</p>
<p>In der Verwaltung: {{link_verwaltung}}</p>`,
  },
];

// Rechnungen gibt es zu jedem Auftrag, alles andere hier gehört zu Buchungen
for (const t of TEMPLATES) if (t.pdf !== 'invoice') t.module = 'bookings';

// Platzhalter. block: liefert HTML (Liste, Tabelle, Link) und gehört auf eine eigene Zeile.
// only: nur in diesen Vorlagen sinnvoll
const PLACEHOLDERS = [
  { key: 'briefanrede', label: 'Briefanrede, z. B. „Sehr geehrte Frau Muster“ (ohne Anrede: „Guten Tag Maria Muster“), ohne Komma' },
  { key: 'anrede', label: 'Anrede der buchenden Person, z. B. „Frau“ (leer ohne Anrede)' },
  { key: 'vorname', label: 'Vorname der buchenden Person' },
  { key: 'nachname', label: 'Nachname der buchenden Person' },
  { key: 'firma', label: 'Firma bzw. Organisation' },
  { key: 'email', label: 'E-Mail der buchenden Person' },
  { key: 'buchungsnummer', label: 'z. B. B-2026-00012' },
  { key: 'status', label: 'Status der Buchung, z. B. „Bestätigt“' },
  { key: 'veranstaltung', label: 'Titel der Veranstaltung' },
  { key: 'termin', label: 'Datum bzw. Zeitraum des Termins' },
  { key: 'ort', label: 'Ort(e) des Termins' },
  { key: 'zeiten', label: 'Tage und Uhrzeiten als Liste', block: true },
  { key: 'anzahl', label: 'Anzahl Personen bzw. Plätze' },
  { key: 'teilnehmende', label: 'Teilnehmende als Liste (bei „nur Anzahl“: die Anzahl)', block: true },
  { key: 'positionen', label: 'Positionen mit Preisen und Summe als Tabelle (leer bei Preisart „Abrechnung außerhalb“)', block: true },
  { key: 'summe', label: 'Gesamtbetrag (bei Preisart „Abrechnung außerhalb“: dieser Text)' },
  { key: 'link', label: 'Link zur Seite der Buchung', block: true },
  { key: 'zahlung', label: 'Bitte um Online-Zahlung mit Link (nur wenn online bezahlt werden soll und noch offen ist, sonst leer)', block: true, only: ['booking_confirmed', 'request_confirmed'] },
  { key: 'nachweise', label: 'Fehlende Nachweise mit Frist als Liste', block: true },
  { key: 'angaben', label: 'Antworten auf die Buchungsfragen als Liste (je Buchung und je Person)', block: true },
  { key: 'nachweis', label: 'Bezeichnung des Nachweises', only: ['proof_rejected'] },
  { key: 'person', label: 'Person, zu der der Nachweis gehört', only: ['proof_rejected'] },
  { key: 'grund', label: 'Begründung der Ablehnung', only: ['proof_rejected'] },
  { key: 'rechnungsnummer', label: 'Nummer der Rechnung bzw. Storno-Rechnung', only: ['invoice', 'invoice_cancellation'] },
  { key: 'rechnungsbetrag', label: 'Betrag der Rechnung', only: ['invoice', 'invoice_cancellation'] },
  { key: 'faellig_am', label: 'Zahlbar bis (Datum)', only: ['invoice'] },
  { key: 'zahlungsinfo', label: 'Bitte um Überweisung mit Betrag, Frist, Bankverbindung und Zahlungsreferenz (leer, wenn nichts zu zahlen ist)', block: true, only: ['invoice', 'invoice_cancellation'] },
  { key: 'aenderung', label: 'Was geändert wurde (z. B. „Max Muster storniert“), mit Hinweis zur Erstattung', block: true, only: ['booking_changed', 'staff_booking_changed'] },
  { key: 'erstattung', label: 'Hinweis zur Erstattung mit Betrag (leer, wenn nichts bezahlt ist)', block: true, only: ['occurrence_cancelled'] },
  { key: 'link_verwaltung', label: 'Link zur Buchung in der Verwaltung', block: true, only: ['staff_new_booking', 'staff_booking_changed'] },
  { key: 'tickets', label: 'Hinweis auf die Tickets mit QR-Code im Anhang (leer ohne Tickets)', block: true, only: ['booking_confirmed', 'request_confirmed', 'booking_changed'] },
  { key: 'teilnehmer_vorname', label: 'Vorname der teilnehmenden Person', only: ['participant_ticket'] },
  { key: 'teilnehmer_nachname', label: 'Nachname der teilnehmenden Person', only: ['participant_ticket'] },
  { key: 'ticket', label: 'QR-Code des Tickets als Bild, darunter der Code', block: true, only: ['participant_ticket'] },
  { key: 'absender', label: 'Name des Absenders (Einstellungen)' },
];

const byKey = Object.fromEntries(TEMPLATES.map((t) => [t.key, t]));
/**
 * Vorlagen anderer Module, die nicht zu einer Buchung gehören (z. B. Raumanfragen).
 * set: { module, refType, placeholders, templates, shipped: { <sprache>: { <key>: { subject, body } } },
 *        async load(id, { staff }) → { to, lang, values: { text, html } } | null, sample(lang) → { text, html } }
 * recipient: booker (übersetzbar; who: Bezeichnung in der Verwaltung) oder staff
 */
function registerTemplates(set) {
  for (const t of set.templates) {
    const def = { attachPdf: false, requires: set.module, ...t, set };
    TEMPLATES.push(def);
    byKey[t.key] = def;
  }
}

const placeholdersFor = (key) => ((byKey[key] && byKey[key].set) ? byKey[key].set.placeholders : PLACEHOLDERS).filter((p) => !p.only || p.only.includes(key));

module.exports = { registerTemplates, TEMPLATES, PLACEHOLDERS, byKey, placeholdersFor };
