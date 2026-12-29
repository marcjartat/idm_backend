const config = require('../../config');
const repo = require('./pricing.repository');
const calc = require('./pricing.calc');
const service = require('./pricing.service');

// Erweiterungen für ein Preisziel (z. B. Veranstaltungen) und dessen Kinder (Termine).
// Vertrag der Erweiterungen siehe src/lib/extensions.js, Aufbau des Ziels siehe index.js.

const unique = (list) => [...new Set(list)];
const DISPLAYS = ['all', 'from'];

/** Ortsauswahl: eingerückt, aktive plus die bereits verwendeten */
function locationOptions(tree, used) {
  return tree.flat
    .filter((n) => n.is_active || used.has(n.id))
    .map((n) => ({ value: n.id, label: `${' '.repeat(n.depth)}${n.name} (${n.type_label})${n.is_active ? '' : ' – deaktiviert'}` }));
}

/**
 * Anzeige „ab“: je Preisgruppe nur der günstigste Preis. Hat eine Gruppe mehrere Preise
 * (z. B. je Tisch oder Bereich), wird er als „ab …“ ohne Ort gezeigt.
 */
function summarizeFrom(prices) {
  const byGroup = new Map();
  for (const p of prices) (byGroup.get(p.group.key) || byGroup.set(p.group.key, []).get(p.group.key)).push(p);
  return [...byGroup.values()].map((list) => {
    if (list.length === 1) return list[0];
    const min = list.reduce((a, b) => (b.total < a.total ? b : a));
    return { ...min, location: null, is_from: true };
  });
}

/** Preisart und Anzeige aus dem Formular. modes: Preisarten des Ziels */
const readSettings = (body, modes = calc.MODES) => ({
  mode: modes.includes(body.pricing_mode) ? body.pricing_mode : null,
  display: DISPLAYS.includes(body.pricing_display) ? body.pricing_display : 'all',
});

function makeExtensions(target, isEnabled) {
  const parent = { table: target.table, fk: target.fk, settings: target.settings, keepRowsWithoutMode: true };
  const child = target.children ? { table: target.children.table, fk: target.children.fk, settings: target.children.settings } : null;
  const modes = target.modes || calc.MODES;
  const modeLabels = Object.fromEntries(Object.entries(service.MODE_LABELS).filter(([m]) => modes.includes(m)));
  const unitLabels = { ...service.UNIT_LABELS, ...(target.unitLabels || {}) };

  /** Gemeinsame Formulardaten */
  async function formBase(rows, used) {
    const tree = await service.loadTree();
    const groups = await repo.listGroups();
    const usedGroups = new Set(rows.map((r) => r.group));
    return {
      target,
      tree,
      currency: config.currency,
      unitLabels,
      modeLabels,
      defaultTax: service.rateToInput(config.defaultTaxRate),
      groups: groups.filter((g) => g.is_active || usedGroups.has(g.id)).map((g) => ({ value: g.id, label: g.label + (g.is_active ? '' : ' – deaktiviert') })),
      locationOptions: locationOptions(tree, new Set(used)),
    };
  }

  /**
   * Wirksame Preise von Kindern (Terminen): eigene Liste oder die geerbte.
   * Öffentlich mit Anzeige „ab“ zusammengefasst, sonst alle (z. B. Vorschau in der Verwaltung).
   * summarize: false liefert auch öffentlich jeden einzelnen Preis (z. B. Auswahl beim Buchen).
   * → { [id]: { mode, display, inherited, currency, prices: [...], from, from_text } }
   */
  async function childPricing(ids, { publicOnly, summarize = publicOnly, lang = 'de' }) {
    if (!child || !ids.length) return {};
    const ctxs = await target.children.contexts(ids);
    const present = ids.filter((id) => ctxs[id]);
    const ownSettings = await repo.settingsFor(child, present);
    const ownRows = await repo.rowsFor(child, Object.keys(ownSettings));
    const parentIds = unique(present.map((id) => ctxs[id].parentId));
    const parentSettings = await repo.settingsFor(parent, parentIds);
    const parentRows = await repo.rowsFor(parent, parentIds);
    const tree = await service.loadTree(lang);
    // Bezeichnungen in der Sprache der Anfrage (Gruppen, Einheiten, Orte)
    const groupIds = unique([...ownRows, ...parentRows].map((r) => r.price_group_id));
    const groupLabels = Object.fromEntries(Object.entries(await service.tr.forLang(groupIds, lang)).filter(([, t]) => t.label).map(([id, t]) => [id, t.label]));
    const units = service.unitLabelsFor(target, lang);
    const out = {};
    for (const id of present) {
      const ctx = ctxs[id];
      const own = ownSettings[id] !== undefined;
      const st = (own ? ownSettings[id] : parentSettings[ctx.parentId]) || { mode: null, display: 'all' };
      const rows = own ? ownRows.filter((r) => r.entity_id === id) : parentRows.filter((r) => r.entity_id === ctx.parentId);
      let prices = st.mode === 'prices'
        ? calc.effective(rows, ctx, { publicOnly, tree }).map((h) => service.priceOut(h, { tree, unitLabels: units, groupLabels, lang }))
        : [];
      if (summarize && st.display === 'from') prices = summarizeFrom(prices);
      const from = prices.length ? Math.min(...prices.map((p) => p.total)) : null;
      out[id] = {
        mode: st.mode, display: st.display, inherited: !own, currency: config.currency,
        prices, from, from_text: from == null ? null : service.formatMoney(from, lang),
      };
    }
    return out;
  }

  /* ---------- Ziel selbst (Veranstaltung) ---------- */

  const parentExt = {
    name: 'pricing',
    isEnabled,
    formView: 'pricing/_form',

    async form(entity, body) {
      const saved = entity && entity.id ? await repo.rowsFor(parent, [entity.id]) : [];
      const st = (entity && entity.id && (await repo.settingsFor(parent, [entity.id]))[entity.id]) || { mode: '', display: 'all' };
      const rows = body ? service.rowIndexes(body).map((i) => service.rawRow(body, i)) : saved.map(service.rowToRaw);
      return {
        ...(await formBase(rows, saved.map((r) => r.location_id).filter(Boolean))),
        child: false, dateWindow: true, rows,
        mode: body ? body.pricing_mode || '' : st.mode,
        display: body ? body.pricing_display || 'all' : st.display,
      };
    },

    async read(body, { entity }) {
      if (body.pricing_present !== '1') return { values: null, errors: {} };
      const settings = readSettings(body, modes);
      const currentRows = entity && entity.id ? await repo.rowsFor(parent, [entity.id]) : [];
      const { rows, errors } = service.readRows(body, {
        groups: await repo.listGroups(), tree: await service.loadTree(), currentRows, dateWindow: true,
      });
      if (settings.mode === 'prices' && !rows.length && !Object.keys(errors).length)
        errors.pricing = 'Bitte mindestens einen Preis erfassen oder eine andere Preisart wählen.';
      return { values: { settings, rows }, errors };
    },

    async save(conn, entityId, values) {
      if (values == null) return;
      await repo.save(conn, parent, entityId, values.settings, values.rows);
    },

    async copy(conn, fromId, toId) {
      await repo.copy(conn, parent, fromId, toId);
    },

    /** { mode, from, from_text }: from = günstigster Preis der kommenden Termine (null ohne Preis) */
    async output(ids, { publicOnly, lang } = {}) {
      const settings = await repo.settingsFor(parent, ids);
      const kids = child ? await target.children.upcoming(ids) : [];
      const priced = await childPricing(kids.map((k) => k.id), { publicOnly, lang });
      const out = {};
      for (const id of ids) {
        const totals = kids.filter((k) => k.parentId === id && priced[k.id] && priced[k.id].from != null).map((k) => priced[k.id].from);
        const from = totals.length ? Math.min(...totals) : null;
        out[id] = {
          mode: settings[id] ? settings[id].mode : null, currency: config.currency,
          from, from_text: from == null ? null : service.formatMoney(from, lang),
        };
      }
      return out;
    },
  };

  /* ---------- Kinder (Termine) ---------- */

  const childExt = child && {
    name: 'pricing',
    isEnabled,
    formView: 'pricing/_form',
    publicView: 'pricing/_public',

    async form(entity, body) {
      const id = entity && entity.id;
      const parentId = entity[target.children.parentKey];
      const ownSt = id ? (await repo.settingsFor(child, [id]))[id] : undefined;
      const ownRows = ownSt ? await repo.rowsFor(child, [id]) : [];
      const parentSt = (await repo.settingsFor(parent, [parentId]))[parentId] || { mode: null, display: 'all' };
      const parentRows = await repo.rowsFor(parent, [parentId]);
      const own = body ? body.pricing_own === '1' : !!ownSt;
      let rows;
      if (body) rows = service.rowIndexes(body).map((i) => service.rawRow(body, i));
      else if (ownSt) rows = ownRows.map(service.rowToRaw);
      // Vorlage für eine eigene Liste: Kopie der geerbten Zeilen (ohne Terminzeitraum, der ist hier sinnlos)
      else rows = parentRows.map((r, i) => ({ ...service.rowToRaw(r, i), id: '', dfrom: '', duntil: '' }));
      const st = ownSt || { mode: parentSt.mode || 'prices', display: parentSt.display };
      const used = [...ownRows, ...parentRows].map((r) => r.location_id).filter(Boolean);
      const base = await formBase(rows, used);
      return {
        ...base,
        child: true, dateWindow: false, own, rows,
        mode: body ? body.pricing_mode || '' : st.mode,
        display: body ? body.pricing_display || 'all' : st.display,
        inherited: {
          mode: parentSt.mode,
          display: parentSt.display,
          rows: parentRows.map((r) => ({
            group: r.group_label, amount: service.formatMoney(r.amount_cents), unit: unitLabels[r.unit], tax: service.formatRate(r.tax_rate),
            is_public: r.is_public, is_from: r.is_from, conditions: service.conditionsText(r), note: r.note, location_id: r.location_id,
            location: r.location_id && base.tree.byId.get(r.location_id) ? base.tree.byId.get(r.location_id).name : null,
          })),
        },
        // Vorschau der wirksamen Preise des gespeicherten Termins, auch nicht öffentliche
        preview: id ? (await childPricing([id], { publicOnly: false }))[id] || null : null,
      };
    },

    async read(body, { entity }) {
      if (body.pricing_present !== '1') return { values: null, errors: {} };
      if (body.pricing_own !== '1') return { values: { own: false }, errors: {} };
      const errors = {};
      const settings = readSettings(body);
      if (!settings.mode) errors.pricing = 'Bitte eine Preisart wählen.';
      const currentRows = entity && entity.id ? await repo.rowsFor(child, [entity.id]) : [];
      const r = service.readRows(body, { groups: await repo.listGroups(), tree: await service.loadTree(), currentRows, dateWindow: false });
      Object.assign(errors, r.errors);
      if (settings.mode === 'prices' && !r.rows.length && !Object.keys(errors).length)
        errors.pricing = 'Bitte mindestens einen Preis erfassen oder eine andere Preisart wählen.';
      return { values: { own: true, settings, rows: r.rows }, errors };
    },

    async save(conn, entityId, values) {
      if (values == null) return;
      if (!values.own) await repo.save(conn, child, entityId, { mode: null }, []);
      else await repo.save(conn, child, entityId, values.settings, values.rows);
    },

    async copy(conn, fromId, toId) {
      await repo.copy(conn, child, fromId, toId);
    },

    async output(ids, { publicOnly, lang } = {}) {
      return childPricing(ids, { publicOnly, lang });
    },
  };

  return { parentExt, childExt, childPricing, lists: [parent, child].filter(Boolean) };
}

module.exports = { makeExtensions };
