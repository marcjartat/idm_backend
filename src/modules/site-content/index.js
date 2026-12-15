const path = require('path');
const routes = require('./site-content.routes');
const service = require('./site-content.service');

// Optionales Modul „Texte und Links“: Textbausteine, Links (Impressum, Datenschutz, …), allgemeiner Kontakt
// und Seitenname, übersetzbar. Für eigene Frontends in GET /api/config, dazu auf den eigenen öffentlichen Seiten
// (Einleitung der Liste, des Buchungsformulars und der Anfrage; Datenschutz und Teilnahmebedingungen beim Buchen).
module.exports = {
  name: 'site-content',
  label: 'Texte und Links',
  description: 'Textbausteine, Links (Impressum, Datenschutz, Teilnahmebedingungen …), allgemeiner Kontakt und Seitenname, übersetzbar.',
  optional: true,
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    require('../../lib/access').registerArea({ key: 'site-content', label: 'Texte und Links', prefixes: ['/admin/site-content'], module: 'site-content' });
    require('../../lib/public-config').register((lang) => service.publicData(lang));
    const modules = require('../../lib/modules');
    app.use('/admin/site-content', modules.gate('site-content', routes.admin));
    app.locals.nav.push({ href: '/admin/site-content', label: 'Texte und Links', order: 72, group: 'settings', module: 'site-content' });
  },
};
