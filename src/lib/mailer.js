const fs = require('fs/promises');
const path = require('path');
const nodemailer = require('nodemailer');
const config = require('../config');
const mailGraph = require('./mail-graph');

// E-Mail-Versand. Drei Arten:
//   file  schreibt jede Mail als .eml nach MAIL_DIR (nichts geht hinaus)
//   smtp  verschickt über einen SMTP-Server
//   graph verschickt über Microsoft Graph (Microsoft 365), nur in der Verwaltung einstellbar
// Die Angaben kommen aus der Konfiguration (.env) oder, wenn ein Admin sie unter Verwaltung › Mailversand
// festgelegt hat, von dort (configure()).
//
// Vorsicht wie gehabt: nur einzelne, streng geprüfte Adressen (ohne Namen, Listen, Kommentare), und Datei- bzw.
// URL-Zugriffe beim Zusammenbauen der Mail sind abgeschaltet.

// Eine einzelne Adresse ohne Namen, Kommentare oder Listen
const ADDRESS_RE = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
const isAddress = (a) => typeof a === 'string' && a.length <= 254 && ADDRESS_RE.test(a);

/**
 * Versandart: { source: 'env'|'custom', transport: 'smtp'|'graph'|'file', from,
 *   smtp: { host, port, security: 'starttls'|'tls'|'none'|'auto', user, pass },
 *   graph: { tenant, clientId, secret } }
 *   starttls = Verschlüsselung Pflicht (meist Port 587), tls = von Anfang an (meist 465),
 *   none = unverschlüsselt (nur für Server im eigenen Netz), auto = STARTTLS, wenn angeboten (alte .env-Angabe)
 */
const fromEnv = () => {
  const c = config.mail;
  return {
    source: 'env', transport: c.transport, from: c.from,
    smtp: { host: c.smtp.host, port: c.smtp.port, security: c.smtp.secure ? 'tls' : 'auto', user: c.smtp.user, pass: c.smtp.pass },
  };
};

let custom = null;
let transport = null;

const current = () => custom || fromEnv();

/** Eigene Angaben aus der Verwaltung setzen; null = wieder die Konfiguration (.env) */
function configure(settings) {
  custom = settings ? { ...settings, source: 'custom' } : null;
  if (transport && transport.close) transport.close();
  transport = null;
}

const SAFE = { disableFileAccess: true, disableUrlAccess: true };

function createTransport(s) {
  if (s.transport !== 'smtp') {
    // Mail nur zusammenbauen (info.message); bei graph geht sie so an Microsoft, sonst in den Ordner
    const t = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: s.transport === 'graph' ? 'windows' : 'unix', ...SAFE });
    if (s.transport === 'graph') t.graph = mailGraph.create(s.graph);
    return t;
  }
  const m = s.smtp;
  return nodemailer.createTransport({
    host: m.host, port: m.port,
    secure: m.security === 'tls',
    requireTLS: m.security === 'starttls',
    ignoreTLS: m.security === 'none',
    auth: m.user ? { user: m.user, pass: m.pass || '' } : undefined,
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000,
    ...SAFE,
  });
}

function getTransport() {
  if (!transport) transport = createTransport(current());
  return transport;
}

const permanent = (msg) => Object.assign(new Error(msg), { permanent: true });

// Kopfzeilen: keine Zeilenumbrüche, kein Einschleusen weiterer Felder
const header = (s, max = 255) => String(s || '').replace(/[\r\n]+/g, ' ').slice(0, max);

async function sendVia(t, s, m) {
  if (!isAddress(m.to)) throw permanent(`Ungültige Empfängeradresse: ${String(m.to).slice(0, 100)}`);
  if (!isAddress(s.from)) throw permanent('Die Absenderadresse ist keine gültige Adresse (Verwaltung › Mailversand bzw. MAIL_FROM).');
  const msg = {
    from: m.fromName ? { name: header(m.fromName, 100), address: s.from } : s.from,
    to: m.to,
    replyTo: isAddress(m.replyTo) ? m.replyTo : undefined,
    subject: header(m.subject),
    html: m.html,
    text: m.text,
    attachments: (m.attachments || []).map((a) => ({ filename: header(a.filename, 120), content: a.content, contentType: a.contentType, ...(a.cid ? { cid: a.cid } : {}) })),
  };
  const info = await t.sendMail(msg);
  if (s.transport === 'graph') await t.graph.send(s.from, info.message);
  if (s.transport === 'file') {
    await fs.mkdir(config.mail.dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const name = `${stamp}-${m.to.replace(/[^A-Za-z0-9@._-]/g, '_')}.eml`;
    await fs.writeFile(path.join(config.mail.dir, name), info.message);
  }
  return info;
}

/**
 * Eine Mail senden. m: { to, subject, html, text, fromName, replyTo, attachments: [{ filename, content (Buffer), contentType, cid? }] }
 * cid: Bild im Text einbetten (<img src="cid:…">)
 * Wirft einen Fehler mit permanent: true, wenn ein Neuversuch nichts ändert (ungültige Adresse).
 */
const send = (m) => sendVia(getTransport(), current(), m);

/** Zum Ausprobieren noch nicht gespeicherter Angaben: Verbindung prüfen bzw. eine Mail damit senden */
async function trySettings(s, m = null) {
  const t = createTransport(s);
  try {
    if (s.transport === 'smtp') await t.verify();
    if (s.transport === 'graph') await t.graph.token();
    return m ? await sendVia(t, s, m) : null;
  } finally {
    if (t.close) t.close();
  }
}

const SECURITY_TEXT = { starttls: 'STARTTLS', tls: 'TLS', none: 'unverschlüsselt', auto: 'STARTTLS, wenn angeboten' };

/** Zur Anzeige in der Verwaltung */
function describe() {
  const c = current();
  const src = c.source === 'custom' ? 'Verwaltung › Mailversand' : 'Konfiguration (.env)';
  if (c.transport === 'graph') return { transport: 'graph', source: c.source, sourceText: src, text: 'Microsoft 365 (Graph)', from: c.from };
  return c.transport === 'smtp'
    ? { transport: 'smtp', source: c.source, sourceText: src, text: `SMTP ${c.smtp.host}:${c.smtp.port} (${SECURITY_TEXT[c.smtp.security]})`, from: c.from }
    : { transport: 'file', source: c.source, sourceText: src, text: `Nur in den Ordner ${path.relative(config.root, config.mail.dir)} (nichts wird verschickt)`, from: c.from };
}

module.exports = { send, isAddress, describe, configure, trySettings, fromEnv, SECURITY_TEXT };
