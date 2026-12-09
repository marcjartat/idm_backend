const path = require('path');
const jobs = require('../../lib/jobs');
const auth = require('./auth');
const routes = require('./users.routes');
const service = require('./users.service');
const repo = require('./users.repository');

// Kernmodul: Benutzer:innen der Verwaltung, Anmeldung und Rechte.
// - Anmeldung mit E-Mail und Passwort (scrypt), Sperre nach Fehlversuchen, Sitzungen in der Datenbank.
// - Rechte je Bereich (lib/access.js): Module melden ihre Verwaltungsseiten als Bereich an; je Person
//   kein Zugriff, ansehen oder bearbeiten. Admins dürfen alles, auch Benutzer:innen und Module.
// - Einladung und „Passwort vergessen“ per Link in einer E-Mail.
// - Erster Admin über die Kommandozeile: npm run user:admin -- <e-mail> "<Name>"
module.exports = {
  name: 'users',
  label: 'Benutzer:innen',
  description: 'Anmeldung, Benutzer:innen der Verwaltung und ihre Rechte je Bereich.',
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    // Vor allen anderen Routen: Sitzung laden, Herkunft prüfen, /admin schützen
    app.use(auth.loadSession);
    app.use(auth.sameOrigin);
    app.use('/admin', auth.requireAccess);
    app.use(routes.pub);
    app.use('/admin/profil', routes.profile);
    app.use('/admin/users', routes.admin);
    app.locals.nav.push({ href: '/admin/users', label: 'Benutzer:innen', order: 69, group: 'settings' });
    jobs.register('user-sessions', 60 * 60 * 1000, service.purge);
  },
  findById: repo.findById,
};
