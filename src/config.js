const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const root = path.resolve(__dirname, '..');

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
  // Preise (Modul pricing): Währung (ISO 4217) und Vorgabe für den Steuersatz neuer Preiszeilen
  currency: process.env.CURRENCY || 'EUR',
  defaultTaxRate: process.env.DEFAULT_TAX_RATE != null ? Number(process.env.DEFAULT_TAX_RATE) : 20,
  // Buchungen (Modul bookings)
  booking: {
    numberPrefix: process.env.BOOKING_NUMBER_PREFIX || 'B',
    // Wann bei einer Anfrage der Preis gilt (Vorgabe): request = bei der Anfrage, confirmation = bei der Bestätigung
    priceFixedAt: process.env.BOOKING_PRICE_FIXED_AT === 'confirmation' ? 'confirmation' : 'request',
    // Adresse der AGB bzw. Teilnahmebedingungen; gesetzt = Zustimmung beim Buchen verpflichtend
    termsUrl: process.env.BOOKING_TERMS_URL || null,
    defaultCountry: process.env.BOOKING_DEFAULT_COUNTRY || 'AT',
    // Länder oben in der Auswahl, durch Komma getrennt
    topCountries: (process.env.BOOKING_TOP_COUNTRIES || 'AT,DE,CH,IT,LI').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
  },
  // Rechnungen (Modul invoices): Präfix der Rechnungsnummer, z. B. R-2026-00001
  invoice: {
    numberPrefix: process.env.INVOICE_NUMBER_PREFIX || 'R',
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
  uploadDir: path.resolve(root, process.env.UPLOAD_DIR || 'storage/uploads'),
  maxUploadBytes: (Number(process.env.MAX_UPLOAD_MB) || 10) * 1024 * 1024,
};
