/** Nächste Nummer eines Nummernkreises je Zeitraum, in der Transaktion conn (lückenlos bei Commit) */
async function nextNumber(conn, name, period) {
  await conn.query(
    `INSERT INTO number_sequences (name, period, value) VALUES (?, ?, LAST_INSERT_ID(1))
     ON DUPLICATE KEY UPDATE value = LAST_INSERT_ID(value + 1)`, [name, period]);
  const [[r]] = await conn.query('SELECT LAST_INSERT_ID() AS n');
  return Number(r.n);
}

module.exports = { nextNumber };
