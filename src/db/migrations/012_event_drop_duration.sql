-- Bisherige Dauer in Tage umrechnen (angefangene Tage zählen voll), dann die Spalte entfernen.
-- Das UPDATE lässt sich gefahrlos wiederholen, falls das ALTER scheitert.
UPDATE events SET default_days = CEIL(default_duration_minutes / 1440)
 WHERE default_duration_minutes IS NOT NULL AND default_days IS NULL;
ALTER TABLE events DROP COLUMN default_duration_minutes;
