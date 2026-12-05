// Erweiterungspunkte der Termine (siehe src/lib/extensions.js), z. B. abweichende Inhaltsfelder
// oder Referent:innen. Beim Formular eines neuen Termins ist entity { id: null, event_id }.
module.exports = require('../../lib/extensions').create({
  reserved: [
    'id', 'event', 'status', 'cancelled', 'timezone', 'starts_at', 'ends_at', 'first_date', 'last_date',
    'date_text', 'sessions', 'locations', 'capacity', 'waitlist_enabled', 'registration', 'note', 'updated_at',
  ],
});
