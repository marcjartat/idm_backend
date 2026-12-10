-- Modul bookings: Anfragen ohne Termin. Eine Buchung gehört immer zu einer Veranstaltung (event_id),
-- der Termin ist bei Anfragen ohne Termin leer, bis die Redaktion einen zuweist.

ALTER TABLE bookings ADD COLUMN event_id CHAR(36) NULL AFTER occurrence_id;

-- updated_at = updated_at: das Änderungsdatum der Buchungen bleibt, wie es war
UPDATE bookings b JOIN event_occurrences o ON o.id = b.occurrence_id
   SET b.event_id = o.event_id, b.updated_at = b.updated_at WHERE b.event_id IS NULL;

ALTER TABLE bookings
  MODIFY event_id CHAR(36) NOT NULL COMMENT 'Veranstaltung (auch ohne Termin)',
  MODIFY occurrence_id CHAR(36) NULL COMMENT 'leer = Anfrage ohne Termin',
  ADD KEY ix_bookings_event (event_id, status),
  ADD CONSTRAINT fk_bookings_event FOREIGN KEY (event_id) REFERENCES events (id);

-- An der Veranstaltung: Anfragen ohne Termin erlauben (nur bei „Direkt buchen“ oder „Nur Anfrage“)
ALTER TABLE event_booking
  ADD COLUMN event_requests TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Anfragen ohne Termin möglich' AFTER payment_options;
