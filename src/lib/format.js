const STATUS_LABELS = { draft: 'Entwurf', published: 'Veröffentlicht', archived: 'Archiviert' };
const SOURCE_LABELS = { override: 'überschrieben', file: 'von der Datei' };
const MIN_PER_DAY = 1440;

function formatDateTime(d) {
  if (!d) return '–';
  // In der Zeitzone der Instanz, nicht der des Servers
  return new Date(d).toLocaleString('de-AT', { dateStyle: 'medium', timeStyle: 'short', timeZone: require('../config').timezone });
}

function formatDuration(min) {
  if (min == null) return null;
  if (min % MIN_PER_DAY === 0) {
    const d = min / MIN_PER_DAY;
    return d === 1 ? '1 Tag' : `${d} Tage`;
  }
  if (min % 60 === 0) {
    const h = min / 60;
    return h === 1 ? '1 Stunde' : `${h} Stunden`;
  }
  return `${min} Minuten`;
}

function formatBytes(n) {
  if (n == null) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

/** Kurzfassung der Vorgaben für Termine, z. B. „3 Tage · 12 Plätze · Warteliste“. */
function defaultsText(e) {
  const parts = [];
  if (e.default_days != null) parts.push(e.default_days === 1 ? '1 Tag' : `${e.default_days} Tage`);
  if (e.default_start_time) parts.push(`${String(e.default_start_time).slice(0, 5)}${e.default_end_time ? '–' + String(e.default_end_time).slice(0, 5) : ''}`);
  parts.push(e.default_capacity != null ? `${e.default_capacity} Plätze` : 'unbegrenzt');
  if (e.default_waitlist_enabled) parts.push('Warteliste');
  if (e.default_registration_opens_before_minutes != null)
    parts.push(`Anmeldung ab ${formatDuration(e.default_registration_opens_before_minutes)} vorher`);
  if (e.default_registration_closes_before_minutes != null)
    parts.push(`Frist ${formatDuration(e.default_registration_closes_before_minutes)} vorher`);
  return parts.join(' · ');
}

module.exports = {
  MIN_PER_DAY,
  statusLabel: (s) => STATUS_LABELS[s] || s,
  sourceLabel: (s) => SOURCE_LABELS[s] || 'leer',
  STATUS_LABELS,
  formatDateTime,
  formatDuration,
  formatBytes,
  defaultsText,
};
