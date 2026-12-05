-- Preisliste: Anzeige öffentlich alle Preise (all) oder je Preisgruppe nur den günstigsten als „ab …“ (from)
ALTER TABLE event_occurrence_pricing ADD COLUMN display ENUM('all', 'from') NOT NULL DEFAULT 'all' AFTER mode;
