-- Das Inhaltsfeld „Voraussetzungen“ (prerequisites) geht im Modul requirements auf: Die Texte werden zu
-- „Weitere Hinweise“ der Veranstaltung, das Feld wird deaktiviert. Die Feldwerte bleiben erhalten,
-- damit sich das Feld bei Bedarf wieder einschalten lässt.
INSERT IGNORE INTO event_requirement_notes (event_id, note)
SELECT v.event_id, v.value
  FROM event_field_values v
  JOIN field_definitions d ON d.id = v.field_id
 WHERE d.entity_type = 'event' AND d.field_key = 'prerequisites' AND TRIM(v.value) <> '';

UPDATE field_definitions SET is_active = 0 WHERE entity_type = 'event' AND field_key = 'prerequisites';
