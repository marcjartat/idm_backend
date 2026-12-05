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
  uploadDir: path.resolve(root, process.env.UPLOAD_DIR || 'storage/uploads'),
  maxUploadBytes: (Number(process.env.MAX_UPLOAD_MB) || 10) * 1024 * 1024,
};
