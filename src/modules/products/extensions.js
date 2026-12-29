// Erweiterungspunkte der Produkte (Vertrag siehe lib/extensions.js), z. B. für die Preise
module.exports = require('../../lib/extensions').create({ reserved: ['id', 'name', 'text', 'kind', 'stock'] });
