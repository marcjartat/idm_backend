const crypto = require('crypto');
const { promisify } = require('util');

// Passwörter mit scrypt (in Node eingebaut). Format: scrypt$N$r$p$salt$hash (Base64)
const scrypt = promisify(crypto.scrypt);
const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 64;
const MIN_LENGTH = 10;
const MAX_LENGTH = 200;

async function hash(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, KEYLEN, { N, r: R, p: P, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

// Für unbekannte Adressen wird trotzdem gerechnet, damit die Antwortzeit nichts verrät
let dummy = null;

/** → true, wenn password zu stored passt. stored null: rechnet gegen einen Platzhalter und liefert false. */
async function verify(password, stored) {
  if (!stored) {
    if (!dummy) dummy = await hash(crypto.randomBytes(12).toString('hex'));
    await verify(String(password || ''), dummy);
    return false;
  }
  const parts = String(stored).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, salt, key] = parts;
  const expected = Buffer.from(key, 'base64');
  const actual = await scrypt(String(password || ''), Buffer.from(salt, 'base64'), expected.length,
    { N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
  return crypto.timingSafeEqual(actual, expected);
}

/** Regeln für ein neues Passwort → Fehlermeldung oder null */
function problem(password, { email = null, name = null } = {}) {
  const pw = String(password || '');
  if (pw.length < MIN_LENGTH) return `Mindestens ${MIN_LENGTH} Zeichen.`;
  if (pw.length > MAX_LENGTH) return `Höchstens ${MAX_LENGTH} Zeichen.`;
  if (/^(.)\1+$/.test(pw)) return 'Bitte nicht nur ein Zeichen wiederholen.';
  const low = pw.toLowerCase();
  if (email && low === String(email).toLowerCase()) return 'Bitte nicht die E-Mail-Adresse als Passwort verwenden.';
  if (email && low.includes(String(email).split('@')[0].toLowerCase()) && String(email).split('@')[0].length >= 4) return 'Bitte nicht den Namen aus der E-Mail-Adresse verwenden.';
  if (name && String(name).length >= 4 && low.includes(String(name).toLowerCase())) return 'Bitte nicht den eigenen Namen verwenden.';
  if (['passwort123', 'password123', '1234567890', 'qwertzuiop', 'qwertyuiop'].includes(low)) return 'Dieses Passwort ist zu leicht zu erraten.';
  return null;
}

/** Zufälliges Token für Links und Cookies und sein Hash (gespeichert wird nur der Hash) */
function token() {
  const value = crypto.randomBytes(32).toString('base64url');
  return { value, hash: hashToken(value) };
}
const hashToken = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

module.exports = { hash, verify, problem, token, hashToken, MIN_LENGTH };
