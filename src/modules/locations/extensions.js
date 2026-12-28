// Erweiterungspunkte der Orte (siehe src/lib/extensions.js), z. B. Inhaltsfelder,
// später Ausstattung oder Raumpläne als eigene Module.
module.exports = require('../../lib/extensions').create({
  reserved: ['id', 'type', 'name', 'parent_id', 'path', 'path_text', 'is_online', 'address', 'address_from',
    'timezone', 'directions', 'directions_text', 'capacity', 'dimensions'],
});
