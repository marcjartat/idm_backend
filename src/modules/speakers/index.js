const path = require('path');
const modules = require('../../lib/modules');
const routes = require('./speakers.routes');
const { makeOccurrenceExtension } = require('./speakers.service');

// Optionales Modul: Referent:innen bzw. Trainer:innen. Zuordnung je Termin, je Tag überschreibbar.
// Öffentlich sind Name, Funktion, Organisation und Kurzvorstellung; E-Mail und Telefon bleiben intern.
module.exports = {
  name: 'speakers',
  label: 'Referent:innen',
  description: 'Referent:innen bzw. Trainer:innen je Termin, an einzelnen Tagen abweichend.',
  optional: true,
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    // Verwaltungsseiten als Bereich für die Rechte (lib/access.js)
    require('../../lib/access').registerArea({ key: 'speakers', label: 'Referent:innen', prefixes: ['/admin/speakers'], module: 'speakers' });
    // Arbeitsdaten löschen (lib/reset): Referent:innen nur auf Wunsch
    const reset = require('../../lib/reset');
    reset.registerPart({
      key: 'speakers', label: 'Referent:innen', order: 41, optional: true, default: false, count: reset.count('SELECT COUNT(*) AS n FROM speakers'),
      async run(conn) { await conn.query('DELETE FROM speakers'); },
    });
    const events = modules.all().find((m) => m.name === 'events');
    events.extendOccurrence(makeOccurrenceExtension(() => modules.isEnabled('speakers')));
    app.use('/admin/speakers', modules.gate('speakers', routes.admin));
    app.locals.nav.push({ href: '/admin/speakers', label: 'Referent:innen', order: 19, group: 'content', module: 'speakers' });
  },
};
