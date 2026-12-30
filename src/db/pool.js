const { AsyncLocalStorage } = require('async_hooks');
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

/*
 * Gemeinsame Transaktion (withTransaction.shared): Mehrere Module arbeiten nacheinander in einer einzigen, z. B. der Warenkorb.
 * Solange sie läuft, gehen auch verschachtelte withTransaction und pool.query über ihre Verbindung: Jeder Schritt sieht, was der
 * vorige geschrieben hat, und am Ende gilt alles oder nichts. Ereignisse (lib/events) warten bis nach dem Commit.
 */
const context = new AsyncLocalStorage();
/** Laufende gemeinsame Transaktion oder null */
const shared = () => { const s = context.getStore(); return s && !s.done ? s : null; };

const query = pool.query.bind(pool);
pool.query = (...args) => { const s = shared(); return s ? s.conn.query(...args) : query(...args); };

async function run(fn, store) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    let result;
    if (store) {
      store.conn = conn;
      try { result = await context.run(store, () => fn(conn)); } finally { store.done = true; }
    } else result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

/** Führt fn(conn) in einer Transaktion aus und gibt das Ergebnis zurück. */
async function withTransaction(fn) {
  const s = shared();
  return s ? fn(s.conn) : run(fn);
}

/** Wie withTransaction, aber gemeinsam für alles, was fn aufruft (siehe oben) */
withTransaction.shared = async (fn) => {
  if (shared()) return fn(shared().conn);
  const store = { conn: null, done: false, after: [] };
  const result = await run(fn, store);
  for (const next of store.after) await next();
  return result;
};

module.exports = pool;
module.exports.withTransaction = withTransaction;
module.exports.shared = shared;
