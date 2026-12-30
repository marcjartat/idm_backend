const fs = require('fs');
const path = require('path');
const express = require('express');
const format = require('./lib/format');
const registry = require('./lib/modules');

// Module in Abhängigkeitsreihenfolge. Ein neues Modul wird hier eingetragen.
const modules = [
  require('./modules/users'),
  require('./modules/i18n'), // Sprache je Anfrage, vor allen öffentlichen Seiten und der API
  require('./modules/widgets'), // optional, Einbett-Modus muss vor den öffentlichen Seiten greifen
  require('./modules/files'),
  require('./modules/orders'), // Kern: Aufträge, die Klammer um Buchungen und alles, was sonst verkauft wird
  require('./modules/codes'), // Kern: QR-Codes mit hinterlegter Aktion, Scan-Seite /c/<token>
  require('./modules/locations'),
  require('./modules/floor-plans'), // optional, Raumpläne: Orte in einem Bild einzeichnen
  require('./modules/room-booking'), // optional, Räume einzeln oder als Kombination buchbar (nutzt floor-plans, falls an)
  require('./modules/events'),
  require('./modules/speakers'), // optional, erweitert Termine
  require('./modules/series'), // optional, Reihen gleichartiger Veranstaltungen
  require('./modules/calendar'), // optional, Monatskalender der Verwaltung
  require('./modules/categories'), // optional, nach den Modulen, die es als Ziel nutzen
  require('./modules/custom-fields'), // optional, ebenso
  require('./modules/pricing'), // optional, ebenso
  require('./modules/bookings'), // optional, erweitert Veranstaltungen und Termine, nutzt pricing
  require('./modules/products'), // optional, Produkte als Zusätze zu Terminen und Räumen (nutzt pricing)
  require('./modules/salutations'), // optional, Anreden beim Buchen (braucht bookings)
  require('./modules/booking-questions'), // optional, Buchungsfragen je Buchung bzw. Person (braucht bookings)
  require('./modules/site-content'), // optional, Texte und Links (Einleitungen, Impressum, Datenschutz …)
  require('./modules/requirements'), // optional, erweitert Veranstaltungen und Buchungen
  require('./modules/messages'), // optional, Nachrichten und PDF zu Buchungen
  require('./modules/invoices'), // optional, Rechnungen zu Buchungen (braucht messages)
  require('./modules/cart'), // optional, mehreres gemeinsam bestellen (die Kasse selbst steckt in orders)
  require('./modules/payments'), // optional, Online-Zahlung; danach je Anbieter ein Modul
  require('./modules/payments-stripe'), // optional, Anbieter (Schlüssel in .env)
  require('./modules/payments-paypal'),
  require('./modules/payments-mollie'),
  require('./modules/payments-unzer'),
  require('./modules/payments-mpay24'),
  require('./modules/vouchers'), // optional, Gutscheine und Rabattcodes (hängen an orders)
  require('./modules/checkin'), // optional, Check-in per QR-Code und Anwesenheit (braucht bookings)
  require('./modules/reports'), // optional, Berichte mit Export (Berichte bringen die anderen Module mit)
  require('./modules/system'),
];
for (const m of modules) registry.define(m);

const app = express();

app.set('view engine', 'ejs');
app.set('views', [path.join(__dirname, 'views'), ...modules.map((m) => m.viewsDir).filter(Boolean)]);
app.disable('x-powered-by');
Object.assign(app.locals, format, {
  toPlainText: require('./lib/richtext').toPlainText,
  badgeStyle: require('./lib/color').badgeStyle,
});
// Menüpunkte tragen die Module selbst ein: { href, label, order, group, module? }.
// Mit module verschwindet der Punkt, wenn das Modul ausgeschaltet ist. group ordnet ihn in der Seitenleiste ein
// (Schlüssel aus navGroups; unbekannt oder fehlend = „Weitere“). sub: true = eingerückter Unterpunkt; steht über order
// direkt hinter seinem Hauptpunkt (z. B. 15 → 15.1, 15.2). when: Funktion, false = nicht zeigen. also: weitere Pfade, bei
// denen der Punkt aktiv ist. replacedBy: nur zeigen, wenn die Person diese Seite nicht öffnen darf (sie enthält ihn schon).
app.locals.nav = [];
// Hinweise für Admins auf jeder Seite der Verwaltung: Funktionen → { level: 'warn'|'bad', text, href } oder null
app.locals.adminNotices = [];
app.locals.navGroups = [
  { key: 'content', label: 'Inhalte' },
  { key: 'sales', label: 'Buchung und Abrechnung' },
  { key: 'settings', label: 'Einstellungen' },
  { key: 'views', label: 'Ansichten' },
];
app.locals.isModuleEnabled = registry.isEnabled;

// Keine Seite darf von fremden Seiten in einen Rahmen geladen werden (Schutz vor Clickjacking).
// Ausnahme: Widget-Seiten für die erlaubten Webseiten (Modul widgets).
app.use((req, res, next) => {
  res.set('X-Frame-Options', 'SAMEORIGIN');
  res.set('Content-Security-Policy', "frame-ancestors 'self'");
  next();
});

app.use('/static', express.static(path.join(__dirname, '..', 'public')));
// Adresse einer Datei aus public/ mit Version (Änderungszeit), damit Browser nach einem Update nicht die alte Fassung nehmen
app.locals.asset = (p) => {
  let v = '0';
  try { v = Math.floor(fs.statSync(path.join(__dirname, '..', 'public', p)).mtimeMs).toString(36); } catch (err) { /* ohne Datei: feste Version */ }
  return `/static/${p}?v=${v}`;
};
// Für den aktiven Menüpunkt
app.use((req, res, next) => { res.locals.currentPath = req.path; next(); });
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

app.get('/', (req, res) => res.redirect('/admin/events'));

for (const m of modules) m.register(app);
app.locals.nav.sort((a, b) => (a.order || 0) - (b.order || 0));

app.use((req, res) => {
  res.status(404).render('error', { title: 'Nicht gefunden', message: 'Diese Seite gibt es nicht.' });
});

// Nur eigene Fehlermeldungen (HttpError, ValidationError) gehen an die Nutzer:innen. Fremde Fehler,
// z. B. von sendFile, können interne Angaben wie Dateipfade enthalten.
const { HttpError, ValidationError } = require('./lib/errors');
const GENERIC = { 400: 'Die Anfrage ist ungültig.', 404: 'Diese Seite gibt es nicht.', 413: 'Die Anfrage ist zu groß.' };

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  const own = (err instanceof HttpError || err instanceof ValidationError) && status < 500;
  const message = own ? err.message : GENERIC[status] || 'Es ist ein Fehler aufgetreten.';
  if (req.path.startsWith('/api/')) return res.status(status).json({ error: message });
  res.status(status).render('error', { title: 'Fehler', message });
});

module.exports = app;
