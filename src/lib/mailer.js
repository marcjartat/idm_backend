const fs = require('fs/promises');
const path = require('path');
const nodemailer = require('nodemailer');
const config = require('../config');

// E-Mail-Versand. MAIL_TRANSPORT=file schreibt jede Mail als .eml nach MAIL_DIR (nichts geht hinaus),
// smtp verschickt über SMTP_HOST.
//
// Hinweis: nodemailer 6 (die letzte Version für Node 16) hat bekannte Schwachstellen beim Zerlegen von
// Adressen. Darum gehen hier nur einzelne, streng geprüfte Adressen hinein, und Datei- bzw. URL-Zugriffe
// sind abgeschaltet. Mit dem Wechsel auf Node 24 auf eine aktuelle nodemailer-Version gehen.

// Eine einzelne Adresse ohne Namen, Kommentare oder Listen
const ADDRESS_RE = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
const isAddress = (a) => typeof a === 'string' && a.length <= 254 && ADDRESS_RE.test(a);

let transport = null;
function getTransport() {
  if (transport) return transport;
  const safe = { disableFileAccess: true, disableUrlAccess: true };
  if (config.mail.transport === 'smtp') {
    const s = config.mail.smtp;
    transport = nodemailer.createTransport({
      host: s.host, port: s.port, secure: s.secure,
      auth: s.user ? { user: s.user, pass: s.pass } : undefined,
      ...safe,
    });
  } else {
    transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix', ...safe });
  }
  return transport;
}

const permanent = (msg) => Object.assign(new Error(msg), { permanent: true });

// Kopfzeilen: keine Zeilenumbrüche, kein Einschleusen weiterer Felder
const header = (s, max = 255) => String(s || '').replace(/[\r\n]+/g, ' ').slice(0, max);

/**
 * Eine Mail senden. m: { to, subject, html, text, fromName, replyTo, attachments: [{ filename, content (Buffer), contentType }] }
 * Wirft einen Fehler mit permanent: true, wenn ein Neuversuch nichts ändert (ungültige Adresse).
 */
async function send(m) {
  if (!isAddress(m.to)) throw permanent(`Ungültige Empfängeradresse: ${String(m.to).slice(0, 100)}`);
  if (!isAddress(config.mail.from)) throw permanent('MAIL_FROM ist keine gültige Adresse.');
  const msg = {
    from: m.fromName ? { name: header(m.fromName, 100), address: config.mail.from } : config.mail.from,
    to: m.to,
    replyTo: isAddress(m.replyTo) ? m.replyTo : undefined,
    subject: header(m.subject),
    html: m.html,
    text: m.text,
    attachments: (m.attachments || []).map((a) => ({ filename: header(a.filename, 120), content: a.content, contentType: a.contentType })),
  };
  const info = await getTransport().sendMail(msg);
  if (config.mail.transport !== 'smtp') {
    await fs.mkdir(config.mail.dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const name = `${stamp}-${m.to.replace(/[^A-Za-z0-9@._-]/g, '_')}.eml`;
    await fs.writeFile(path.join(config.mail.dir, name), info.message);
  }
  return info;
}

/** Zur Anzeige in der Verwaltung */
function describe() {
  const c = config.mail;
  return c.transport === 'smtp'
    ? { transport: 'smtp', text: `SMTP ${c.smtp.host}:${c.smtp.port}${c.smtp.secure ? ' (TLS)' : ''}`, from: c.from }
    : { transport: 'file', text: `Nur in den Ordner ${path.relative(config.root, c.dir)} (nichts wird verschickt)`, from: c.from };
}

module.exports = { send, isAddress, describe };
