const config = require('./config');
const migrate = require('./db/migrate');
const app = require('./app');
const modules = require('./lib/modules');
const jobs = require('./lib/jobs');
const outbox = require('./lib/outbox');

migrate()
  .then(() => modules.load())
  .then(() => {
    app.listen(config.port, () => console.log(`Läuft auf http://localhost:${config.port}`));
    // Warteschlange (E-Mails usw.) alle 5 Sekunden abarbeiten; Module melden weitere Aufgaben an
    jobs.register('outbox', 5000, outbox.run);
    jobs.start();
  })
  .catch((err) => {
    console.error('Start fehlgeschlagen:', err.message);
    process.exit(1);
  });
