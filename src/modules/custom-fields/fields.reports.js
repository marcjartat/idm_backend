// Inhaltsfelder der Veranstaltungen als Spalten in Berichten mit Terminen (lib/reports, z. B. Auslastung).
// Werte des Termins, wo er abweichen darf und einen eigenen hat, sonst der Veranstaltung. Ohne Text mit Formatierung.
const db = require('../../db/pool');
const reports = require('../../lib/reports');
const modules = require('../../lib/modules');

const TYPES = ['text', 'number', 'boolean', 'select'];
const TYPE_OF = { number: 'number', text: 'text', boolean: 'text', select: 'text' };

const columns = {
  key: 'custom-fields', target: 'occurrence', module: 'custom-fields',
  async columns(ctx) {
    if (!modules.isEnabled('events')) return [];
    const [defs] = await db.query("SELECT id, field_key, label, type, child_override FROM field_definitions WHERE entity_type = 'event' AND is_active = 1 AND type IN (?) ORDER BY sort_order, label", [TYPES]);
    ctx.cfDefs = defs;
    return defs.map((d) => ({ key: `cf_${d.field_key}`, label: d.label, type: TYPE_OF[d.type] }));
  },
  async values(rows, ctx) {
    const defs = ctx.cfDefs;
    if (!defs.length || !rows.length) return {};
    const ids = defs.map((d) => d.id);
    const [ev] = await db.query('SELECT event_id, field_id, value FROM event_field_values WHERE event_id IN (?) AND field_id IN (?)', [[...new Set(rows.map((r) => r.event_id))], ids]);
    const [oc] = await db.query('SELECT occurrence_id, field_id, value FROM event_occurrence_field_values WHERE occurrence_id IN (?) AND field_id IN (?)', [rows.map((r) => r.id), ids]);
    const out = {};
    for (const r of rows) {
      out[r.id] = {};
      for (const d of defs) {
        const own = d.child_override ? oc.find((x) => x.occurrence_id === r.id && x.field_id === d.id) : null;
        const v = own || ev.find((x) => x.event_id === r.event_id && x.field_id === d.id);
        if (!v || v.value == null || v.value === '') continue;
        out[r.id][`cf_${d.field_key}`] = d.type === 'number' ? Number(v.value) : d.type === 'boolean' ? (v.value === '1' ? 'ja' : 'nein') : v.value;
      }
    }
    return out;
  },
};

module.exports = { register: () => reports.registerColumns(columns) };
