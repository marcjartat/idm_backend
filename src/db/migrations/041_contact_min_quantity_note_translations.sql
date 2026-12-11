-- Kontakt je Veranstaltung (am Termin abweichend), Antwortadresse der Mails zu Buchungen,
-- Mindestanzahl bei Anfragen ohne Termin, Übersetzungen kurzer Hinweise (Tage, Preise, Termin).

ALTER TABLE events
  ADD COLUMN contact_email VARCHAR(255) NULL COMMENT 'öffentlich, z. B. akademie@…' AFTER description,
  ADD COLUMN contact_phone VARCHAR(50)  NULL AFTER contact_email,
  ADD COLUMN reply_to_email VARCHAR(255) NULL COMMENT 'Antwortadresse der Mails zu Buchungen; leer = Kontakt-E-Mail' AFTER contact_phone;

ALTER TABLE event_occurrences
  ADD COLUMN contact_email VARCHAR(255) NULL COMMENT 'leer = von der Veranstaltung' AFTER note,
  ADD COLUMN contact_phone VARCHAR(50)  NULL AFTER contact_email,
  ADD COLUMN note_tr JSON NULL COMMENT 'Übersetzungen von note: { "en": "…" }' AFTER note;

ALTER TABLE event_booking
  ADD COLUMN event_request_min INT NULL COMMENT 'Mindestanzahl Personen bei Anfragen ohne Termin' AFTER event_requests;

-- Kurze Hinweise werden als JSON je Sprache an der Zeile gespeichert: Zeilen werden beim Speichern
-- teils neu geschrieben (Preise), so bleiben die Übersetzungen an der Zeile.
ALTER TABLE event_occurrence_sessions ADD COLUMN note_tr JSON NULL COMMENT 'Übersetzungen von note' AFTER note;
ALTER TABLE event_prices ADD COLUMN note_tr JSON NULL COMMENT 'Übersetzungen von note' AFTER note;
ALTER TABLE event_occurrence_prices ADD COLUMN note_tr JSON NULL COMMENT 'Übersetzungen von note' AFTER note;
