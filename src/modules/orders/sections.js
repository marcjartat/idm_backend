/*
 * Abschnitte zu einem Auftrag, die nicht an seiner Art hängen (Rechnungen, Online-Zahlungen). Das Modul meldet sie einmal
 * an, jede Positionsart zeigt sie auf ihren Seiten und ruft sie beim Stornieren auf.
 *
 *   name, isEnabled(), perItem (true: gehört zu den Positionen, auch auf deren Seiten, siehe forItem)
 *   async adminData(order)  → Daten für adminView oder null       Partial: { ext, booking } (booking: Zeile mit status, hold_until)
 *   async publicData(order) → Daten für publicView oder null      Partial: { ext, booking, token }
 *   async cancelData(order) → Daten für cancelView oder null      Felder im Formular „Stornieren“
 *   async onCancel(conn, order, body, user, { by })               in der Transaktion der Stornierung; by: admin | booker
 *   async onReduce(conn, order, { oldTotal, newTotal, refund, user })   in der Transaktion: Betrag geändert (weniger oder mehr)
 *   async apiData(order, lang) → Teil der API unter dem Namen des Abschnitts oder null
 * order: der Auftrag (id, Spalten von orders)
 */
const list = [];
const listeners = [];

function register(s) {
  if (list.some((x) => x.name === s.name)) throw new Error(`Abschnitt ${s.name} ist schon angemeldet`);
  list.push(s);
  listeners.forEach((fn) => fn(s));
}

/** Für Module mit eigenen Erweiterungen (Buchungen): bekommt jeden Abschnitt, auch später angemeldete */
function onRegister(fn) {
  listeners.push(fn);
  list.forEach(fn);
}

/** Für die Seite einer Position in einem Auftrag, der Zahlung und Rechnung selbst führt: nur, was zur Position gehört (Zusätze) */
const forItem = (order, itemId) => (order && order.pay_options != null ? { ...order, onlyItem: itemId } : order);
const fits = (s, order) => !order.onlyItem || s.perItem;

const active = () => list.filter((s) => !s.isEnabled || s.isEnabled());

const collect = (view, data) => async (order) => {
  const out = [];
  for (const s of active().filter((x) => fits(x, order))) {
    const d = s[view] && s[data] ? await s[data](order) : null;
    if (d) out.push({ name: s.name, view: s[view], data: d });
  }
  return out;
};

async function onCancel(conn, order, body, user, opts = { by: 'admin' }) {
  for (const s of active()) if (s.onCancel) await s.onCancel(conn, order, body, user, opts);
}

async function onReduce(conn, order, ctx) {
  for (const s of active()) if (s.onReduce) await s.onReduce(conn, order, ctx);
}

/** { [Name]: Daten } aller Abschnitte, die etwas zu sagen haben */
async function apiData(order, lang) {
  const out = {};
  for (const s of active().filter((x) => fits(x, order))) {
    const d = s.apiData ? await s.apiData(order, lang) : null;
    if (d) out[s.name] = d;
  }
  return out;
}

module.exports = {
  forItem, fits, register, onRegister, onCancel, onReduce, apiData,
  /** → [{ name, view, data }] */
  admin: collect('adminView', 'adminData'), public: collect('publicView', 'publicData'), cancel: collect('cancelView', 'cancelData'),
};
