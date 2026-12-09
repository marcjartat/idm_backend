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
    const events = modules.all().find((m) => m.name === 'events');
    events.extendOccurrence(makeOccurrenceExtension(() => modules.isEnabled('speakers')));
    app.use('/admin/speakers', modules.gate('speakers', routes.admin));
    app.locals.nav.push({ href: '/admin/speakers', label: 'Referent:innen', order: 19, group: 'content', module: 'speakers' });
  },
};
