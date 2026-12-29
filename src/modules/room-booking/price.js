// Beträge aus Formularen, ohne Datenbank

/** '1.200,50', '1200.50', '80' → Cent; leer → null; ungültig → undefined */
function parseMoney(value) {
  let s = String(value == null ? '' : value).replace(/[\s€]/g, '');
  if (!s) return null;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(s)) return undefined;
  return Math.round(Number(s) * 100);
}

const moneyInput = (cents) => (cents == null ? '' : (cents / 100).toFixed(2).replace('.', ','));

module.exports = { parseMoney, moneyInput };
