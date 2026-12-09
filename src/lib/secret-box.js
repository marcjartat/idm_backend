const crypto = require('crypto');
const config = require('../config');

// Geheimnisse, die in der Verwaltung eingegeben werden (z. B. SMTP-Passwort), verschlüsselt in der Datenbank ablegen.
// Schlüssel: SETTINGS_KEY aus der .env (mindestens 32 Zeichen, z. B. 48 zufällige Bytes base64).
// Ein Datenbank-Abzug allein verrät so das Passwort nicht. Geht der Schlüssel verloren, muss das Passwort neu eingegeben werden.
// Format: v1.<iv>.<tag>.<daten> (base64url), AES-256-GCM, mit Zweck als zusätzlicher Prüfung (AAD).

const MIN_KEY = 32;

const available = () => typeof config.settingsKey === 'string' && config.settingsKey.length >= MIN_KEY;

function key() {
  if (!available()) throw new Error(`SETTINGS_KEY fehlt oder ist kürzer als ${MIN_KEY} Zeichen.`);
  return crypto.createHash('sha256').update(config.settingsKey, 'utf8').digest();
}

/** purpose: wofür das Geheimnis ist (z. B. 'mail.smtp_pass'); ein Wert passt nur zu seinem Zweck */
function seal(plain, purpose) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  c.setAAD(Buffer.from(purpose, 'utf8'));
  const data = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv, c.getAuthTag(), data].map((p) => (Buffer.isBuffer(p) ? p.toString('base64url') : p)).join('.');
}

/** Wirft, wenn der Schlüssel fehlt, ein anderer ist oder der Wert verändert wurde */
function open(sealed, purpose) {
  const [v, iv, tag, data] = String(sealed || '').split('.');
  if (v !== 'v1' || !iv || !tag || data == null) throw new Error('Unbekanntes Format.');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  d.setAAD(Buffer.from(purpose, 'utf8'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
}

module.exports = { available, seal, open, MIN_KEY };
