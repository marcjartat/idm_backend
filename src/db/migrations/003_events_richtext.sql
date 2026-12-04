-- summary und description sind ab jetzt bereinigtes HTML aus dem Editor.
-- Bestehender reiner Text wird maskiert, Zeilenumbrüche werden zu <br>.
-- updated_at = updated_at: Die Umstellung zählt nicht als inhaltliche Änderung.
UPDATE events
SET updated_at = updated_at,
    summary =CONCAT('<div>', REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(summary, '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '\r\n', '\n'), '\n', '<br>'), '</div>')
WHERE summary IS NOT NULL AND summary NOT LIKE '<%';

UPDATE events
SET updated_at = updated_at,
    description =CONCAT('<div>', REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(description, '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '\r\n', '\n'), '\n', '<br>'), '</div>')
WHERE description IS NOT NULL AND description NOT LIKE '<%';
