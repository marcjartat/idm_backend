const config = require('./config');
const migrate = require('./db/migrate');
const app = require('./app');
const modules = require('./lib/modules');

migrate()
  .then(() => modules.load())
  .then(() => {
    app.listen(config.port, () => console.log(`Läuft auf http://localhost:${config.port}`));
  })
  .catch((err) => {
    console.error('Start fehlgeschlagen:', err.message);
    process.exit(1);
  });
