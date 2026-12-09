const db = require('../../db/pool');
const mailer = require('../../lib/mailer');
const secretBox = require('../../lib/secret-box');
const { ValidationError } = require('../../lib/errors');

// Mailversand, in der Verwaltung festgelegt (nur Admins). Ohne eigene Angaben gilt die Konfiguration (.env).
// Das SMTP-Passwort liegt verschlüsselt in der Datenbank (lib/secret-box, Schlüssel SETTINGS_KEY in der .env).

const PURPOSE = 'mail_settings.smtp_pass';
const TRANSPORTS = { smtp: 'SMTP-Server', file: 'Nur speichern, nicht verschicken (Test)' };
const SECURITY = {
  starttls: 'STARTTLS (meist Port 587)',
  tls: 'TLS/SSL von Anfang an (meist Port 465)',
  none: 'Unverschlüsselt (nur Server im eigenen Netz)',
};
// Bekannte Anbieter: füllen Server, Port und Verschlüsselung vor (public/js/mail-admin.js)
const PRESETS = [
  { key: 'm365', label: 'Microsoft 365 / Exchange Online', host: 'smtp.office365.com', port: 587, security: 'starttls', hint: 'Benutzer ist die volle E-Mail-Adresse. SMTP-Anmeldung muss für das Postfach erlaubt sein.' },
  { key: 'google', label: 'Google Workspace / Gmail', host: 'smtp.gmail.com', port: 587, security: 'starttls', hint: 'Mit App-Passwort (Zwei-Faktor-Anmeldung muss aktiv sein).' },
  { key: 'ionos', label: 'IONOS', host: 'smtp.ionos.de', port: 587, security: 'starttls', hint: '' },
  { key: 'strato', label: 'STRATO', host: 'smtp.strato.de', port: 465, security: 'tls', hint: '' },
  { key: 'brevo', label: 'Brevo', host: 'smtp-relay.brevo.com', port: 587, security: 'starttls', hint: 'Benutzer und SMTP-Schlüssel aus dem Brevo-Konto.' },
  { key: 'mailgun', label: 'Mailgun (EU)', host: 'smtp.eu.mailgun.org', port: 587, security: 'starttls', hint: '' },
  { key: 'sendgrid', label: 'SendGrid', host: 'smtp.sendgrid.net', port: 587, security: 'starttls', user: 'apikey', hint: 'Benutzer ist wörtlich „apikey“, Passwort der API-Schlüssel.' },
  { key: 'postmark', label: 'Postmark', host: 'smtp.postmarkapp.com', port: 587, security: 'starttls', hint: 'Benutzer und Passwort sind beide das Server-Token.' },
  { key: 'ses', label: 'Amazon SES (Frankfurt)', host: 'email-smtp.eu-central-1.amazonaws.com', port: 587, security: 'starttls', hint: 'SMTP-Zugangsdaten aus der SES-Konsole, nicht die normalen AWS-Schlüssel.' },
];

const HOST_RE = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$|^\[?[0-9A-Fa-f:.]+\]?$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const str = (v) => (v == null ? '' : String(v).trim());

async function row() {
  const [rows] = await db.query('SELECT * FROM mail_settings WHERE id = 1');
  return rows[0] || { source: 'env', transport: 'smtp', smtp_security: 'starttls' };
}

/** Gespeichertes Passwort entschlüsseln; null = keins, Fehler = nicht lesbar (Schlüssel fehlt oder geändert) */
function passOf(r) {
  if (!r.smtp_pass_enc) return null;
  return secretBox.open(r.smtp_pass_enc, PURPOSE);
}

function settingsOf(r, pass) {
  return {
    transport: r.transport, from: r.from_address,
    smtp: { host: r.smtp_host, port: r.smtp_port, security: r.smtp_security, user: r.smtp_user || null, pass },
  };
}

let problem = null; // Hinweis für die Verwaltung, wenn die eigenen Angaben nicht vollständig nutzbar sind

/** Beim Start und nach dem Speichern: Versand auf die eigenen Angaben stellen (oder zurück auf die .env) */
async function load() {
  const r = await row();
  problem = null;
  if (r.source !== 'custom') return mailer.configure(null);
  let pass = null;
  try {
    pass = passOf(r);
  } catch (err) {
    problem = secretBox.available()
      ? 'Das gespeicherte SMTP-Passwort lässt sich nicht entschlüsseln: SETTINGS_KEY wurde geändert. Bitte das Passwort neu eingeben und speichern.'
      : 'SETTINGS_KEY fehlt in der .env, darum ist das gespeicherte SMTP-Passwort nicht lesbar und Mails gehen ohne Anmeldung hinaus. Bitte den Schlüssel wieder eintragen und die App neu starten.';
    console.error('Mailversand:', problem);
  }
  mailer.configure(settingsOf(r, pass));
}

/** Für die Seite: gespeicherte Angaben (ohne Passwort), Angaben aus der .env zum Vergleich */
async function overview() {
  const r = await row();
  const env = mailer.fromEnv();
  return {
    row: r,
    hasPass: !!r.smtp_pass_enc,
    canStorePass: secretBox.available(),
    problem,
    active: mailer.describe(),
    env: { transport: env.transport, from: env.from, host: env.smtp.host, port: env.smtp.port, security: env.smtp.security, user: env.smtp.user, hasPass: !!env.smtp.pass },
  };
}

function toForm(r) {
  const env = mailer.fromEnv();
  const fresh = r.source !== 'custom' && !r.smtp_host;
  return {
    transport: (fresh ? env.transport : r.transport) || 'smtp',
    from_address: r.from_address || (fresh ? env.from : '') || '',
    smtp_host: r.smtp_host || (fresh && env.transport === 'smtp' ? env.smtp.host : '') || '',
    smtp_port: r.smtp_port != null ? String(r.smtp_port) : (fresh && env.transport === 'smtp' ? String(env.smtp.port) : '587'),
    smtp_security: r.smtp_security || 'starttls',
    smtp_user: r.smtp_user || (fresh && env.transport === 'smtp' ? env.smtp.user || '' : ''),
    smtp_pass: '',
    remove_pass: '0',
  };
}

/**
 * Formular prüfen. → { values (für die Tabelle), settings (für den Versand), passChange: 'keep'|'set'|'remove' }
 * Passwortfeld leer = gespeichertes behalten.
 */
async function validate(body) {
  const errors = {};
  const transport = TRANSPORTS[body.transport] ? body.transport : null;
  if (!transport) errors.transport = 'Bitte eine Versandart wählen.';
  const from = str(body.from_address);
  if (!mailer.isAddress(from)) errors.from_address = 'Bitte eine einzelne gültige E-Mail-Adresse angeben.';

  const host = str(body.smtp_host);
  const portRaw = str(body.smtp_port);
  const port = Number(portRaw);
  const security = SECURITY[body.smtp_security] ? body.smtp_security : 'starttls';
  const user = str(body.smtp_user);
  const pass = body.smtp_pass == null ? '' : String(body.smtp_pass); // Leerzeichen gehören zum Passwort
  const removePass = body.remove_pass === '1';
  const smtp = transport === 'smtp';
  if (smtp && !host) errors.smtp_host = 'Bitte den SMTP-Server angeben.';
  else if (host && !HOST_RE.test(host)) errors.smtp_host = 'Bitte nur den Servernamen angeben, z. B. smtp.firma.at (ohne https:// und Port).';
  if (smtp || portRaw) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) errors.smtp_port = 'Bitte einen Port zwischen 1 und 65535 angeben (meist 587 oder 465).';
  }
  if (user.length > 255 || CONTROL_RE.test(user)) errors.smtp_user = 'Bitte einen gültigen Benutzernamen angeben.';
  if (pass.length > 512 || CONTROL_RE.test(pass)) errors.smtp_pass = 'Bitte ein gültiges Passwort angeben.';
  if (pass && !secretBox.available()) errors.smtp_pass = 'Das Passwort lässt sich erst speichern, wenn SETTINGS_KEY in der .env gesetzt ist.';
  if (Object.keys(errors).length) throw new ValidationError(errors);

  const r = await row();
  let passChange = 'keep';
  if (pass) passChange = 'set';
  else if (removePass || !user) passChange = 'remove';
  let usePass = null;
  if (passChange === 'set') usePass = pass;
  else if (passChange === 'keep') {
    try { usePass = passOf(r); } catch (err) {
      throw new ValidationError({ smtp_pass: 'Das gespeicherte Passwort ist nicht lesbar (SETTINGS_KEY fehlt oder wurde geändert). Bitte neu eingeben.' });
    }
  }
  const values = {
    transport, from_address: from, smtp_host: host || null, smtp_port: portRaw ? port : null, smtp_security: security, smtp_user: user || null,
  };
  return { values, passChange, pass, settings: settingsOf(values, usePass) };
}

async function save(body, user) {
  const v = await validate(body);
  const set = { ...v.values, source: 'custom', updated_by_user_id: user ? user.id : null };
  if (v.passChange === 'set') set.smtp_pass_enc = secretBox.seal(v.pass, PURPOSE);
  if (v.passChange === 'remove') set.smtp_pass_enc = null;
  await db.query('UPDATE mail_settings SET ? WHERE id = 1', [set]);
  await load();
}

/** Zurück auf die Konfiguration (.env). Die Angaben hier bleiben gespeichert, nur das Passwort wird gelöscht. */
async function useEnv(user) {
  await db.query("UPDATE mail_settings SET source = 'env', smtp_pass_enc = NULL, updated_by_user_id = ? WHERE id = 1", [user ? user.id : null]);
  await load();
}

/** Fehlermeldung des Servers lesbar und kurz machen */
function explain(err) {
  const code = err && (err.responseCode || err.code);
  const known = {
    EAUTH: 'Anmeldung abgelehnt: Benutzer oder Passwort stimmen nicht, oder SMTP-Anmeldung ist für dieses Konto nicht erlaubt.',
    ECONNECTION: 'Keine Verbindung zum Server. Servername, Port und Verschlüsselung prüfen.',
    ETIMEDOUT: 'Der Server antwortet nicht (Zeitüberschreitung). Servername, Port und Firewall prüfen.',
    ESOCKET: 'Verbindungsfehler. Passt die Verschlüsselung zum Port (465 = TLS, 587 = STARTTLS)?',
    EDNS: 'Servername nicht gefunden.',
    ENOTFOUND: 'Servername nicht gefunden.',
  };
  const detail = String((err && err.message) || err).replace(/\s+/g, ' ').slice(0, 300);
  if (/STARTTLS/i.test(detail)) return `Der Server bietet keine Verschlüsselung per STARTTLS an. Andere Verschlüsselung oder anderen Port wählen (465 = TLS). (${detail})`;
  return known[err && err.code] ? `${known[err.code]} (${detail})` : `Fehler${code ? ` ${code}` : ''}: ${detail}`;
}

/**
 * Formularangaben ausprobieren, ohne zu speichern. to = Adresse für eine Testmail, sonst nur Verbindung prüfen.
 * → { ok, message }
 */
async function test(body, to) {
  const v = await validate(body);
  if (to != null && !mailer.isAddress(str(to))) throw new ValidationError({ test_to: 'Bitte eine gültige E-Mail-Adresse für die Testmail angeben.' });
  try {
    await mailer.trySettings(v.settings, to == null ? null : {
      to: str(to),
      subject: 'Testmail aus der Veranstaltungsverwaltung',
      text: 'Diese Testmail wurde unter Verwaltung › Mailversand ausgelöst. Kommt sie an, passen die Angaben.',
      html: '<p>Diese Testmail wurde unter <b>Verwaltung › Mailversand</b> ausgelöst. Kommt sie an, passen die Angaben.</p>',
    });
  } catch (err) {
    return { ok: false, message: explain(err) };
  }
  if (v.settings.transport !== 'smtp') return { ok: true, message: to == null ? 'Bei „Nur speichern“ gibt es keine Verbindung zu prüfen.' : 'Testmail im Ordner gespeichert (nicht verschickt).' };
  return { ok: true, message: to == null ? 'Verbindung und Anmeldung erfolgreich.' : `Testmail an ${str(to)} verschickt. Bitte auch im Spam-Ordner nachsehen.` };
}

module.exports = { TRANSPORTS, SECURITY, PRESETS, load, overview, toForm, save, useEnv, test };
