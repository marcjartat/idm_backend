-- Buchung selbst verwalten über den Link der Buchung: was Buchende ändern bzw. stornieren dürfen und bis wann
-- (Buchungsart der Veranstaltung bzw. eines Termins), und stornierte Personen innerhalb einer Buchung.

ALTER TABLE event_booking
  ADD COLUMN manage_edit           TINYINT(1)        NOT NULL DEFAULT 0 COMMENT 'Personen ändern bzw. austauschen' AFTER max_per_booking,
  ADD COLUMN manage_cancel         TINYINT(1)        NOT NULL DEFAULT 0 COMMENT 'ganze Buchung stornieren, Anfrage zurückziehen' AFTER manage_edit,
  ADD COLUMN manage_cancel_persons TINYINT(1)        NOT NULL DEFAULT 0 COMMENT 'einzelne Personen stornieren' AFTER manage_cancel,
  ADD COLUMN manage_days           SMALLINT UNSIGNED NULL COMMENT 'bis so viele Tage vor Beginn; NULL = bis zum Beginn' AFTER manage_cancel_persons;

ALTER TABLE event_occurrence_booking
  ADD COLUMN manage_edit           TINYINT(1)        NOT NULL DEFAULT 0 AFTER max_per_booking,
  ADD COLUMN manage_cancel         TINYINT(1)        NOT NULL DEFAULT 0 AFTER manage_edit,
  ADD COLUMN manage_cancel_persons TINYINT(1)        NOT NULL DEFAULT 0 AFTER manage_cancel,
  ADD COLUMN manage_days           SMALLINT UNSIGNED NULL AFTER manage_cancel_persons;

-- Storniert: zählt nicht mehr (Plätze, Positionen, Nachweise, Mails), bleibt in der Verwaltung sichtbar
ALTER TABLE booking_participants
  ADD COLUMN cancelled_at DATETIME(3) NULL AFTER sort_order;
