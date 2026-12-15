// Bereiche der Verwaltung und Rechte je Bereich.
//
// Ein Modul meldet seine Verwaltungsseiten als Bereich an:
//   access.registerArea({ key: 'bookings', label: 'Buchungen', prefixes: ['/admin/bookings'], module: 'bookings' })
// Für jede Person gilt je Bereich: kein Zugriff, read (ansehen) oder write (ansehen und ändern).
// Admins dürfen alles. Seiten unter /admin, die zu keinem Bereich gehören (z. B. Benutzer, Module), sind nur für Admins.
// Ansehen = GET/HEAD, alles andere braucht write.
const areas = new Map();
const LEVELS = { read: 'ansehen', write: 'bearbeiten' };

function registerArea(a) {
  if (!a || !a.key || !a.label || !Array.isArray(a.prefixes)) throw new Error('Bereich braucht key, label und prefixes');
  if (areas.has(a.key)) throw new Error(`Bereich ${a.key} ist doppelt angemeldet`);
  areas.set(a.key, { key: a.key, label: a.label, prefixes: a.prefixes, module: a.module || null, hint: a.hint || null });
}

/** Weiterer Pfad für einen bestehenden Bereich (z. B. Kalender gehört zu Veranstaltungen und Termine) */
function addPrefix(key, prefix) {
  const a = areas.get(key);
  if (!a) throw new Error(`Bereich ${key} gibt es nicht`);
  if (!a.prefixes.includes(prefix)) a.prefixes.push(prefix);
}

const list = () => [...areas.values()];
const get = (key) => areas.get(key) || null;

/** Bereich zu einem Pfad (längster passender Präfix) oder null */
function areaFor(path) {
  let best = null;
  let len = -1;
  for (const a of areas.values()) {
    for (const p of a.prefixes) {
      if ((path === p || path.startsWith(`${p}/`)) && p.length > len) { best = a; len = p.length; }
    }
  }
  return best;
}

/**
 * Darf user im Bereich area mindestens level? user: { is_admin, permissions: { area: 'read'|'write' } }
 * Ein Bereich, den niemand angemeldet hat, gilt als frei (z. B. Erweiterung ohne eigene Verwaltung).
 */
function can(user, area, level = 'read') {
  if (!user) return false;
  if (user.is_admin) return true;
  if (!areas.has(area)) return true;
  const have = user.permissions && user.permissions[area];
  if (!have) return false;
  return level === 'read' ? true : have === 'write';
}

/** Darf user diesen Pfad mit dieser Methode aufrufen? */
function canPath(user, path, method = 'GET') {
  if (!user) return false;
  if (user.is_admin) return true;
  const a = areaFor(path);
  if (!a) return false;
  return can(user, a.key, ['GET', 'HEAD'].includes(method) ? 'read' : 'write');
}

module.exports = { LEVELS, registerArea, addPrefix, list, get, areaFor, can, canPath };
