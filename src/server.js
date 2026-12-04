const config = require('./config');
const migrate = require('./db/migrate');
const app = require('./app');

migrate()
  .then(() => {
    app.listen(config.port, () => console.log(`Läuft auf http://localhost:${config.port}`));
  })
  .catch((err) => {
    console.error('Start fehlgeschlagen:', err.message);
    process.exit(1);
  });
