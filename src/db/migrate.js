const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const config = require('../config');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Verbindet sich mit der DB; wartet, solange der Container noch hochfährt. */
async function connect(retries = 30) {
  for (let i = 1; ; i++) {
    try {
      const conn = await mysql.createConnection({ ...config.db, multipleStatements: true, timezone: 'Z' });
      await conn.query("SET time_zone = '+00:00'"); // wie im Pool: Vorgaben und NOW() in UTC
      return conn;
    } catch (err) {
      const notReady = ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'PROTOCOL_CONNECTION_LOST'].includes(err.code);
      if (!notReady || i >= retries) throw err;
      if (i === 1) console.log(`Warte auf die Datenbank (${config.db.host}:${config.db.port}) …`);
      await sleep(2000);
    }
  }
}

/**
 * Spielt alle noch nicht angewendeten .sql-Dateien in Namensreihenfolge ein.
 *
 * MySQL schreibt Schemaänderungen (CREATE, ALTER, RENAME …) sofort fest, auch in einer Transaktion.
 * Scheitert eine Datei mittendrin, bleiben ihre ersten Schritte bestehen und sie ist nicht als
 * erledigt eingetragen. Deshalb: pro Datei möglichst nur eine Schemaänderung, oder Schritte,
 * die sich gefahrlos wiederholen lassen.
 */
async function migrate() {
  const conn = await connect();
  // Nur ein Prozess migriert; ein zweiter wartet, bis der erste fertig ist
  const [[lock]] = await conn.query("SELECT GET_LOCK('schema_migrations', 120) AS ok");
  if (lock.ok !== 1) {
    await conn.end();
    throw new Error('Migrationen sind gesperrt (läuft ein anderer Prozess?)');
  }
  try {
    await conn.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name VARCHAR(255) PRIMARY KEY,
      applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    const [rows] = await conn.query('SELECT name FROM schema_migrations');
    const done = new Set(rows.map((r) => r.name));
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      console.log(`Migration: ${file}`);
      await conn.query(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
      await conn.query('INSERT INTO schema_migrations (name) VALUES (?)', [file]);
    }
  } finally {
    await conn.query("SELECT RELEASE_LOCK('schema_migrations')").catch(() => {});
    await conn.end();
  }
}

module.exports = migrate;

if (require.main === module) {
  migrate()
    .then(() => console.log('Migrationen abgeschlossen.'))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
