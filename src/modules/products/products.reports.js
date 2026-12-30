// Bericht „Zusätze“: was für Küche, Technik usw. vorzubereiten ist, je Termin bzw. Raum und je Auftrag, dazu einzeln bestellte Produkte
const db = require('../../db/pool');
const reports = require('../../lib/reports');
const kinds = require('../orders/kinds');
const addons = require('../orders/addons');
const repo = require('./products.repository');
const sales = require('./sales');

module.exports = {
  key: 'addons', label: 'Zusätze und Produkte', module: 'products', order: 35,
  description: 'Gebuchte Produkte wie Essen oder Technik je Termin und Raumbuchung, mit Liste der Aufträge und einzeln bestellten Produkten.',
  filters: ['period', 'day', 'event', 'occurrence', 'location', 'category', 'status'],
  extra: [
    { key: 'product', label: 'Produkt', options: async () => (await repo.list()).map((p) => ({ value: p.id, label: p.name })) },
    { key: 'group', label: 'Gruppe', options: async () => (await repo.groups()).map((g) => ({ value: g.id, label: g.label })) },
  ],
  async run(f) {
    const items = new Map();
    for (const k of kinds.enabled()) if (k.reportItems) for (const x of await k.reportItems(f)) items.set(x.id, x);
    const products = new Map((await repo.list()).map((p) => [p.id, p]));
    let rows = (await addons.list([...items.keys()])).filter((r) => ['active', 'requested'].includes(r.status));
    if (f.extra.product) rows = rows.filter((r) => r.product_id === f.extra.product);
    if (f.extra.group) rows = rows.filter((r) => products.has(r.product_id) && products.get(r.product_id).group_id === f.extra.group);
    const itemIds = [...new Set(rows.map((r) => r.item_id))];
    const [orders] = itemIds.length ? await db.query('SELECT oi.id, oi.kind, od.number, od.first_name, od.last_name, od.company FROM order_items oi JOIN orders od ON od.id = oi.order_id WHERE oi.id IN (?)', [itemIds]) : [[]];
    const order = new Map(orders.map((o) => [o.id, o]));
    const names = {};
    for (const o of orders) if (kinds.get(o.kind).personNames && rows.some((r) => r.item_id === o.id && r.participant_id)) Object.assign(names, await kinds.get(o.kind).personNames(o.id));

    const sums = new Map();
    const list = rows.map((r) => {
      const x = items.get(r.item_id);
      const o = order.get(r.item_id);
      // Deutscher Name des Produkts; die Zeile selbst ist in der Sprache des Auftrags
      const product = products.has(r.product_id) ? products.get(r.product_id).name : r.label;
      const key = [x.place_key || x.title, x.from, product].join('|');
      const s = sums.get(key) || sums.set(key, { date: x.from, until: x.to, title: x.title, place: x.place, product, fixed: 0, open: 0, orders: new Set() }).get(key);
      s[r.status === 'active' ? 'fixed' : 'open'] += r.quantity;
      s.orders.add(r.item_id);
      return { date: x.from, title: x.title, place: x.place, product, quantity: r.quantity, status: addons.STATUSES[r.status], person: names[r.participant_id] || '', number: o.number, name: `${o.last_name} ${o.first_name}`, company: o.company || '', _href: kinds.get(o.kind).adminUrl(o.id) };
    });
    const by = (a, b) => String(a.date || '').localeCompare(String(b.date || '')) || a.title.localeCompare(b.title, 'de') || a.product.localeCompare(b.product, 'de');
    const over = [...sums.values()].map((s) => ({ ...s, orders: s.orders.size })).sort(by);
    const base = [{ key: 'date', label: 'Beginn', type: 'date' }, { key: 'title', label: 'Termin bzw. Raum' }, { key: 'place', label: 'Ort' }, { key: 'product', label: 'Zusatz' }];
    const oc = [base[0], { key: 'until', label: 'Ende', type: 'date' }, ...base.slice(1), { key: 'fixed', label: 'Menge', type: 'int' }, { key: 'open', label: 'Noch offen', type: 'int' }, { key: 'orders', label: 'Aufträge', type: 'int' }];
    const single = await sales.reportRows(f, products);
    const sc = [{ key: 'date', label: 'Bestellt', type: 'date' }, { key: 'product', label: 'Produkt' }, { key: 'when', label: 'Zeitraum' }, { key: 'quantity', label: 'Menge', type: 'int' }, { key: 'status', label: 'Stand' }, { key: 'number', label: 'Auftrag' }, { key: 'name', label: 'Name' }, { key: 'company', label: 'Firma' }];
    return {
      tables: [
        { name: 'Übersicht', columns: oc, rows: over, totals: over.length ? reports.sum(over, oc, ['fixed', 'open'], 'Summe') : null },
        { name: 'Aufträge', columns: [...base, { key: 'quantity', label: 'Menge', type: 'int' }, { key: 'status', label: 'Stand' }, { key: 'person', label: 'Für' }, { key: 'number', label: 'Auftrag' }, { key: 'name', label: 'Name' }, { key: 'company', label: 'Firma' }], rows: list.sort(by) },
        ...(single.length ? [{ name: 'Einzeln bestellt', columns: sc, rows: single }] : []),
      ],
      notes: [over.some((r) => r.open) ? '„Noch offen“: Zusätze auf Anfrage, über die das Team noch entscheidet.' : null, single.length ? '„Einzeln bestellt“: Ware steht hier, bis sie übergeben ist, danach nur im Zeitraum der Bestellung. Leihgegenstände zählen mit ihrem Leihzeitraum.' : null].filter(Boolean),
    };
  },
};
