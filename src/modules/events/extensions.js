// Erweiterungspunkte der Veranstaltungen (siehe src/lib/extensions.js)
module.exports = require('../../lib/extensions').create({
  reserved: ['id', 'slug', 'title', 'summary', 'summary_text', 'description', 'status', 'defaults', 'images', 'occurrences', 'next_occurrence', 'updated_at', 'contact', 'duration', 'lang', 'fallback'],
});
