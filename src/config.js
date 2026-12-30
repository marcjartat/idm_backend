const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const root = path.resolve(__dirname, '..');

const env = (name) => (process.env[name] || '').trim() || null;
/** Alte Variable ohne _TEST/_LIVE, nur wenn der Schlüssel zum Modus passt */
const legacy = (name, fits) => { const v = env(name); return v && fits(v) ? v : null; };
/** Alte Variable, die zu einer anderen gehört (Webhook-Secret zum Schlüssel) */
const legacyPaired = (name, keyName, fits) => (legacy(keyName, fits) ? env(name) : null);

module.exports = {
  root,
  port: Number(process.env.PORT) || 3000,
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'app',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'events',
    // Nur für eine lokale Datenbank ohne TLS (MySQL 8 caching_sha2_password), nie in Produktion
    allowPublicKeyRetrieval: process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL === 'true',
  },
  // Zeitzone der Instanz: Vorgabe für Orte und Termine, Anzeige im Admin
  timezone: process.env.TIMEZONE || 'Europe/Vienna',
  // Gesetzliche Feiertage im Kalender der Verwaltung: Länder mit Komma, z. B. AT oder AT,DE; leer = keine
  holidays: process.env.HOLIDAYS || '',
  // Preise (Modul pricing): Währung (ISO 4217) und Vorgabe für den Steuersatz neuer Preiszeilen
  currency: process.env.CURRENCY || 'EUR',
  defaultTaxRate: process.env.DEFAULT_TAX_RATE != null ? Number(process.env.DEFAULT_TAX_RATE) : 20,
  // Aufträge: gemeinsamer Nummernkreis für alles, was verkauft wird, z. B. A-2026-00001
  orderNumberPrefix: process.env.ORDER_NUMBER_PREFIX || 'A',
  // Buchungen (Modul bookings)
  booking: {
    // Wann bei einer Anfrage der Preis gilt (Vorgabe): request = bei der Anfrage, confirmation = bei der Bestätigung
    priceFixedAt: process.env.BOOKING_PRICE_FIXED_AT === 'confirmation' ? 'confirmation' : 'request',
    // Adresse der AGB bzw. Teilnahmebedingungen; gesetzt = Zustimmung beim Buchen verpflichtend
    termsUrl: process.env.BOOKING_TERMS_URL || null,
    // gesetzt = Zustimmung zur Datenschutzerklärung beim Buchen und Anfragen Pflicht
    privacyUrl: process.env.BOOKING_PRIVACY_URL || null,
    defaultCountry: process.env.BOOKING_DEFAULT_COUNTRY || 'AT',
    // Länder oben in der Auswahl, durch Komma getrennt
    topCountries: (process.env.BOOKING_TOP_COUNTRIES || 'AT,DE,CH,IT,LI').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
    // Seite der Buchung in einem eigenen Frontend, mit {token} als Platzhalter, z. B. https://www.example.com/buchung/{token}.
    // Gilt für Links in E-Mails und PDF und als Rückkehr nach der Zahlung, wenn das Frontend keine return_url schickt.
    // Leer = die Buchungsseite dieser App.
    pageUrl: (() => {
      const v = (process.env.BOOKING_PAGE_URL || '').trim();
      try { return v.includes('{token}') && /^https?:$/.test(new URL(v.replace('{token}', 'x')).protocol) ? v : null; } catch (err) { return null; }
    })(),
    // Frontends, zu denen es nach der Online-Zahlung zurückgehen darf (Origins, durch Komma getrennt), z. B. http://localhost:3001
    returnOrigins: (process.env.BOOKING_RETURN_ORIGINS || '').split(',').map((s) => {
      try { return new URL(s.trim()).origin; } catch (err) { return null; }
    }).filter((o) => o && o !== 'null'),
  },
  // Seite einer Raumanfrage in einem eigenen Frontend, mit {token} als Platzhalter. Leer = die Seite dieser App.
  roomRequestPageUrl: (() => {
    const v = (process.env.ROOM_REQUEST_PAGE_URL || '').trim();
    try { return v.includes('{token}') && /^https?:$/.test(new URL(v.replace('{token}', 'x')).protocol) ? v : null; } catch (err) { return null; }
  })(),
  // Seite eines Auftrags mit mehreren Positionen (Warenkorb) in einem eigenen Frontend, mit {token}. Leer = die Seite dieser App.
  orderPageUrl: (() => {
    const v = (process.env.ORDER_PAGE_URL || '').trim();
    try { return v.includes('{token}') && /^https?:$/.test(new URL(v.replace('{token}', 'x')).protocol) ? v : null; } catch (err) { return null; }
  })(),
  // Rechnungen (Modul invoices): Präfix der Rechnungsnummer, z. B. R-2026-00001
  invoice: {
    numberPrefix: process.env.INVOICE_NUMBER_PREFIX || 'R',
  },
  // Online-Zahlung (Modul payments und je Anbieter ein Modul). Schlüssel nur hier, nie in der Datenbank.
  payments: {
    holdMinutes: Math.min(Math.max(Number(process.env.PAYMENT_HOLD_MINUTES) || 30, 5), 120),
    // Eingebaute Testzahlung ohne Anbieter: Vorgabe nur, solange PUBLIC_URL auf localhost zeigt
    testProvider: process.env.PAYMENT_TEST_PROVIDER != null
      ? process.env.PAYMENT_TEST_PROVIDER === 'true'
      : /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(process.env.PUBLIC_URL || 'http://localhost'),
  },
  // Je Anbieter ein Satz für den Testbetrieb (Test-API des Anbieters) und einer für den Produktivbetrieb.
  // Welcher gilt, wird in der Verwaltung umgeschaltet (Zahlungen). Ältere Einzel-Variablen ohne _TEST/_LIVE
  // zählen für den Modus, zu dem ihr Schlüssel passt (z. B. sk_live_… = live).
  stripe: {
    test: { secretKey: env('STRIPE_SECRET_KEY_TEST') || legacy('STRIPE_SECRET_KEY', (k) => k.startsWith('sk_test_')), webhookSecret: env('STRIPE_WEBHOOK_SECRET_TEST') || legacyPaired('STRIPE_WEBHOOK_SECRET', 'STRIPE_SECRET_KEY', (k) => k.startsWith('sk_test_')) },
    live: { secretKey: env('STRIPE_SECRET_KEY_LIVE') || legacy('STRIPE_SECRET_KEY', (k) => k.startsWith('sk_live_')), webhookSecret: env('STRIPE_WEBHOOK_SECRET_LIVE') || legacyPaired('STRIPE_WEBHOOK_SECRET', 'STRIPE_SECRET_KEY', (k) => k.startsWith('sk_live_')) },
  },
  paypal: {
    test: { clientId: env('PAYPAL_CLIENT_ID_TEST') || (process.env.PAYPAL_MODE !== 'live' ? env('PAYPAL_CLIENT_ID') : null), clientSecret: env('PAYPAL_CLIENT_SECRET_TEST') || (process.env.PAYPAL_MODE !== 'live' ? env('PAYPAL_CLIENT_SECRET') : null) },
    live: { clientId: env('PAYPAL_CLIENT_ID_LIVE') || (process.env.PAYPAL_MODE === 'live' ? env('PAYPAL_CLIENT_ID') : null), clientSecret: env('PAYPAL_CLIENT_SECRET_LIVE') || (process.env.PAYPAL_MODE === 'live' ? env('PAYPAL_CLIENT_SECRET') : null) },
  },
  mollie: {
    test: { apiKey: env('MOLLIE_API_KEY_TEST') || legacy('MOLLIE_API_KEY', (k) => k.startsWith('test_')) },
    live: { apiKey: env('MOLLIE_API_KEY_LIVE') || legacy('MOLLIE_API_KEY', (k) => k.startsWith('live_')) },
  },
  unzer: {
    test: { privateKey: env('UNZER_PRIVATE_KEY_TEST') || legacy('UNZER_PRIVATE_KEY', (k) => k.startsWith('s-')) },
    live: { privateKey: env('UNZER_PRIVATE_KEY_LIVE') || legacy('UNZER_PRIVATE_KEY', (k) => k.startsWith('p-')) },
  },
  // mPAY24: Test- und Produktivsystem sind getrennte Konten (Händler-ID 9… bzw. 7…)
  mpay24: {
    test: { merchantId: env('MPAY24_MERCHANT_ID_TEST'), password: env('MPAY24_SOAP_PASSWORD_TEST') },
    live: { merchantId: env('MPAY24_MERCHANT_ID_LIVE'), password: env('MPAY24_SOAP_PASSWORD_LIVE') },
  },
  // Anmeldung (Kernmodul users)
  auth: {
    // Ohne Aktivität endet eine Sitzung nach so vielen Stunden, spätestens aber nach so vielen Tagen
    sessionIdleHours: Math.min(Math.max(Number(process.env.SESSION_IDLE_HOURS) || 12, 1), 168),
    sessionMaxDays: Math.min(Math.max(Number(process.env.SESSION_MAX_DAYS) || 14, 1), 90),
    // Nach so vielen Fehlversuchen ist das Konto so viele Minuten gesperrt
    lockAfter: 5,
    lockMinutes: 15,
    inviteDays: 7,
    resetMinutes: 60,
  },
  // Öffentliche Adresse der App, für Links in E-Mails und PDF (ohne / am Ende)
  publicUrl: (process.env.PUBLIC_URL || `http://localhost:${Number(process.env.PORT) || 3000}`).replace(/\/+$/, ''),
  // E-Mail-Versand: file = nur in einen Ordner schreiben (Entwicklung), smtp = wirklich verschicken
  mail: {
    transport: process.env.MAIL_TRANSPORT === 'smtp' ? 'smtp' : 'file',
    from: process.env.MAIL_FROM || 'noreply@example.com',
    dir: path.resolve(root, process.env.MAIL_DIR || 'storage/mails'),
    smtp: {
      host: process.env.SMTP_HOST || 'localhost',
      port: Number(process.env.SMTP_PORT) || 587,
      // true = TLS von Anfang an (meist Port 465); sonst STARTTLS, wenn der Server es anbietet
      secure: process.env.SMTP_SECURE === 'true',
      user: process.env.SMTP_USER || null,
      pass: process.env.SMTP_PASS || null,
    },
  },
  // Schlüssel für Geheimnisse, die in der Verwaltung eingegeben werden (z. B. SMTP-Passwort); mindestens 32 Zeichen
  settingsKey: process.env.SETTINGS_KEY || null,
  uploadDir: path.resolve(root, process.env.UPLOAD_DIR || 'storage/uploads'),
  maxUploadBytes: (Number(process.env.MAX_UPLOAD_MB) || 10) * 1024 * 1024,
};
