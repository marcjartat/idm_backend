// Öffentliche Angaben der Instanz für eigene Frontends (GET /api/config) und die öffentlichen Seiten.
// Module steuern Teile bei: register(async (lang) => ({ texts: { list_intro: '…' } })).
// Ergebnisse werden zusammengeführt; texts je Schlüssel.

const providers = [];

function register(fn) {
  providers.push(fn);
}

/** { texts: {…}, …weitere Angaben der Module } in einer Sprache */
async function collect(lang) {
  const out = { texts: {} };
  for (const fn of providers) {
    const part = (await fn(lang)) || {};
    const { texts, ...rest } = part;
    Object.assign(out.texts, texts || {});
    Object.assign(out, rest);
  }
  return out;
}

/** Nur die Texte, z. B. für die öffentliche Liste */
const texts = async (lang) => (await collect(lang)).texts;

module.exports = { register, collect, texts };
