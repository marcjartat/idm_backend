-- Vorgaben der Veranstaltung: statt Dauer in Minuten Anzahl Tage und übliche Uhrzeiten.
-- Damit füllt das Formular eines neuen Termins seine Tage vor.
ALTER TABLE events
  ADD COLUMN default_days       SMALLINT UNSIGNED NULL COMMENT 'Anzahl Tage eines Termins' AFTER description,
  ADD COLUMN default_start_time TIME NULL COMMENT 'übliche Beginnzeit je Tag' AFTER default_days,
  ADD COLUMN default_end_time   TIME NULL COMMENT 'übliche Endzeit je Tag' AFTER default_start_time;
