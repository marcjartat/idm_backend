const mysql = require('mysql2/promise');
const config = require('../config');

const pool = mysql.createPool({
  ...config.db,
  connectionLimit: 10,
  timezone: 'Z',
  charset: 'utf8mb4',
});

// Die App rechnet in UTC (timezone 'Z'). Auch die Sitzung der Datenbank auf UTC stellen: Sonst liefern NOW(),
// CURRENT_TIMESTAMP und Spalten-Vorgaben die Ortszeit des Servers (z. B. MariaDB unter Plesk mit Europe/Vienna),
// und Vergleiche mit UTC_TIMESTAMP() (Warteschlange, Fristen) verschieben sich um die Zeitverschiebung.
pool.on('connection', (conn) => { conn.query("SET time_zone = '+00:00'"); });

/** Führt fn(conn) in einer Transaktion aus und gibt das Ergebnis zurück. */
async function withTransaction(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

module.exports = pool;
module.exports.withTransaction = withTransaction;
