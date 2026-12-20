// Nachweise als Spalten je Person (lib/reports): Bericht „Teilnehmende“, Teilnehmerseite und Listenvorlagen.
// Eine Spalte je Voraussetzung mit dem Stand des Nachweises (offen, eingereicht, geprüft, abgelehnt).
const db = require('../../db/pool');
const reports = require('../../lib/reports');
const { PROOF_STATUSES } = require('./requirements.service');

const columns = {
  key: 'requirements', target: 'participant', module: 'requirements',
  async columns(ctx, rows) {
    const ids = rows.map((r) => r.participant_id).filter(Boolean);
    ctx.rqRows = ids.length ? (await db.query(
      `SELECT x.participant_id, x.requirement_id, x.label, x.status, r.slug, r.sort_order FROM booking_participant_requirements x
         LEFT JOIN requirements r ON r.id = x.requirement_id WHERE x.participant_id IN (?)`, [ids]))[0] : [];
    const seen = new Map();
    for (const x of [...ctx.rqRows].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))) if (!seen.has(x.slug || x.requirement_id)) seen.set(x.slug || x.requirement_id, x.label);
    return [...seen.entries()].map(([k, label]) => ({ key: `rq_${k}`, label, summary: true }));
  },
  async values(rows, ctx) {
    const out = {};
    for (const r of rows) {
      out[r.id] = {};
      for (const x of ctx.rqRows.filter((y) => y.participant_id && y.participant_id === r.participant_id)) out[r.id][`rq_${x.slug || x.requirement_id}`] = PROOF_STATUSES[x.status] || x.status;
    }
    return out;
  },
  async catalog() {
    const [list] = await db.query('SELECT slug, label FROM requirements ORDER BY sort_order, label');
    return list.map((r) => ({ key: `rq_${r.slug}`, label: r.label, options: Object.values(PROOF_STATUSES), summary: true }));
  },
};

module.exports = { register: () => reports.registerColumns(columns) };
