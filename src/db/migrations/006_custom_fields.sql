-- Inhaltsfelder werden generisch: Definitionen für alle Entitäten in einer Tabelle,
-- unterschieden über entity_type. Werte bleiben je Entität in einer eigenen Tabelle
-- (z. B. event_field_values), damit echte Fremdschlüssel und ON DELETE CASCADE möglich sind.
RENAME TABLE event_field_definitions TO field_definitions;

ALTER TABLE field_definitions
  ADD COLUMN entity_type VARCHAR(64) NOT NULL DEFAULT 'event' AFTER id,
  RENAME COLUMN occurrence_override TO child_override,
  DROP INDEX uq_event_field_key,
  ADD UNIQUE KEY uq_field_definitions_key (entity_type, field_key);

-- MODIFY ohne DEFAULT entfernt den Übergangs-Default 'event'
ALTER TABLE field_definitions
  MODIFY COLUMN entity_type VARCHAR(64) NOT NULL COMMENT 'Ziel-Entität, z. B. event, location',
  MODIFY COLUMN child_override TINYINT(1) NOT NULL DEFAULT 0
    COMMENT '1 = erbende Einträge (bei event: Termine) dürfen einen eigenen Wert haben';

-- Das Modul heißt jetzt custom-fields; Schaltzustand übernehmen
UPDATE modules SET name = 'custom-fields' WHERE name = 'event-fields';
