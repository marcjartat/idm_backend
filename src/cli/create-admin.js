// Ersten Admin anlegen (oder eine bestehende Person zum Admin machen) und einen Link zum Passwort-Festlegen ausgeben.
//   npm run user:admin -- name@firma.at "Vorname Nachname"
// Es wird kein Passwort eingegeben oder angezeigt; die Person setzt es selbst über den Link (gültig wie eine Einladung).
const crypto = require('crypto');
const config = require('../config');
const migrate = require('../db/migrate');
const db = require('../db/pool');
const { isAddress } = require('../lib/mailer');
const password = require('../modules/users/password');

async function main() {
  const [emailArg, ...nameParts] = process.argv.slice(2);
  const email = String(emailArg || '').trim().toLowerCase();
  const name = nameParts.join(' ').trim();
  if (!isAddress(email)) {
    console.error('Aufruf: npm run user:admin -- <e-mail> "<Name>"');
    process.exitCode = 1;
    return;
  }
  await migrate();
  const [rows] = await db.query('SELECT id, name, is_active, password_hash IS NOT NULL AS has_password FROM users WHERE email = ?', [email]);
  let id;
  if (rows[0]) {
    id = rows[0].id;
    await db.query('UPDATE users SET is_admin = 1, is_active = 1, failed_logins = 0, locked_until = NULL WHERE id = ?', [id]);
    console.log(`${rows[0].name} <${email}> ist jetzt Admin.`);
  } else {
    if (!name) {
      console.error('Für eine neue Person bitte auch den Namen angeben: npm run user:admin -- <e-mail> "<Name>"');
      process.exitCode = 1;
      return;
    }
    id = crypto.randomUUID();
    await db.query('INSERT INTO users (id, name, email, is_admin, is_active) VALUES (?, ?, ?, 1, 1)', [id, name.slice(0, 200), email]);
    console.log(`Admin angelegt: ${name} <${email}>`);
  }
  const t = password.token();
  await db.query('UPDATE user_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL', [new Date(), id]);
  await db.query("INSERT INTO user_tokens (id, user_id, purpose, expires_at) VALUES (?, ?, 'invite', ?)",
    [t.hash, id, new Date(Date.now() + config.auth.inviteDays * 86400000)]);
  console.log(`\nPasswort festlegen (Link gilt ${config.auth.inviteDays} Tage, nur einmal):\n${config.publicUrl}/passwort/${t.value}\n`);
}

main()
  .catch((err) => {
    console.error('Fehlgeschlagen:', err.message);
    process.exitCode = 1;
  })
  .finally(() => db.end());
