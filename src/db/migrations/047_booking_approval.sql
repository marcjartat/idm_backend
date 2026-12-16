-- Freigabe notwendig (Buchungsart „Direkt buchen“): neue Buchungen stehen auf „eingegangen“ (status received),
-- halten ihre Plätze und werden erst mit der Freigabe in der Verwaltung bestätigt.

ALTER TABLE event_booking
  ADD COLUMN approval_required TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'neue Buchungen erst nach Freigabe bestätigt' AFTER payment_options;

ALTER TABLE event_occurrence_booking
  ADD COLUMN approval_required TINYINT(1) NOT NULL DEFAULT 0 AFTER payment_options;
