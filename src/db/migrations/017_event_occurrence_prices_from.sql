-- Preiszeilen: "ab"-Preis (Betrag wird mit „ab“ angezeigt, z. B. wenn er für eine Spanne steht)
ALTER TABLE event_occurrence_prices ADD COLUMN is_from TINYINT(1) NOT NULL DEFAULT 0 AFTER is_public;
