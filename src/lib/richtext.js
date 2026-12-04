const sanitizeHtml = require('sanitize-html');

// Erlaubte Formatierung im Editor: Absätze, fett, kursiv, Links, Listen.
// Alles andere wird entfernt, der Text bleibt erhalten.
const OPTIONS = {
  allowedTags: ['div', 'p', 'br', 'strong', 'b', 'em', 'i', 'a', 'ul', 'ol', 'li'],
  // target nur als „neuer Tab“; rel setzt der Server selbst
  allowedAttributes: { a: ['href', { name: 'target', values: ['_blank'] }, 'rel'] },
  allowedSchemes: ['http', 'https', 'mailto'],
  transformTags: {
    a: sanitizeHtml.simpleTransform('a', { rel: 'noopener noreferrer' }),
  },
};

/** Bereinigtes HTML aus dem Editor oder null, wenn kein Text übrig bleibt. */
function richText(value) {
  if (value == null) return null;
  const html = sanitizeHtml(String(value), OPTIONS).trim();
  const plain = sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} }).replace(/&nbsp;/g, ' ').trim();
  return plain === '' ? null : html;
}

/** Reiner Text, z. B. für Vorschauen oder Meta-Beschreibungen. */
function toPlainText(html) {
  if (!html) return '';
  // Zeilenumbrüche und Blockenden als Leerzeichen; sanitize-html schreibt <br />
  return sanitizeHtml(html.replace(/<br\s*\/?>|<\/(div|p|li)>/gi, ' '), { allowedTags: [], allowedAttributes: {} })
    .replace(/&nbsp;/g, ' ')
    // &amp; zuletzt, sonst würde aus dem Text „&lt;“ ein „<“
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = { richText, toPlainText };
