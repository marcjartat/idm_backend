ALTER TABLE room_bookings ADD COLUMN price_group_key VARCHAR(100) NULL, ADD COLUMN price_group_label VARCHAR(100) NULL COMMENT 'in der Sprache des Auftrags';
