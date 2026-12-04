const path = require('path');
const express = require('express');
const format = require('./lib/format');

// Module in Abhängigkeitsreihenfolge. Ein neues Modul wird hier eingetragen.
const modules = [
  require('./modules/users'),
  require('./modules/files'),
  require('./modules/events'),
  require('./modules/event-fields'), // optional
];

const app = express();

app.set('view engine', 'ejs');
app.set('views', [path.join(__dirname, 'views'), ...modules.map((m) => m.viewsDir).filter(Boolean)]);
app.disable('x-powered-by');
Object.assign(app.locals, format, { toPlainText: require('./lib/richtext').toPlainText });
// Menüpunkte tragen die Module selbst ein: { href, label, order }
app.locals.nav = [];

app.use('/static', express.static(path.join(__dirname, '..', 'public')));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

app.get('/', (req, res) => res.redirect('/admin/events'));

for (const m of modules) m.register(app);
app.locals.nav.sort((a, b) => (a.order || 0) - (b.order || 0));

app.use((req, res) => {
  res.status(404).render('error', { title: 'Nicht gefunden', message: 'Diese Seite gibt es nicht.' });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  const message = status >= 500 ? 'Es ist ein Fehler aufgetreten.' : err.message;
  if (req.path.startsWith('/api/')) return res.status(status).json({ error: message });
  res.status(status).render('error', { title: 'Fehler', message });
});

module.exports = app;
