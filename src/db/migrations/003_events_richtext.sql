-- summary und description sind ab jetzt bereinigtes HTML aus dem Editor.
-- Bis hierher gab es keinen Editor: Jeder bestehende Text ist reiner Text und wird vollständig
-- maskiert, auch wenn er mit „<“ beginnt. Zeilenumbrüche werden zu <br>.
-- updated_at = updated_at: Die Umstellung zählt nicht als inhaltliche Änderung.
UPDATE events
SET updated_at = updated_at,
    summary =CONCAT('<div>', REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(summary, '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '\r\n', '\n'), '\n', '<br>'), '</div>')
WHERE summary IS NOT NULL;

UPDATE events
SET updated_at = updated_at,
    description =CONCAT('<div>', REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(description, '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '\r\n', '\n'), '\n', '<br>'), '</div>')
WHERE description IS NOT NULL;
