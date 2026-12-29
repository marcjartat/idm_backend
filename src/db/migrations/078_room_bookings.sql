-- Raumanfragen und Direktbuchungen liegen gemeinsam in room_bookings; Kunde, Nummer, Preis und Zahlung stehen beim Auftrag.
-- Eine einzige Änderung, also ganz oder gar nicht: Fehlt zu einer Anfrage die Position, scheitert der Verweis und nichts geht verloren.
ALTER TABLE room_requests
  ADD COLUMN kind VARCHAR(10) NOT NULL DEFAULT 'request' COMMENT 'request | booking (direkt gebucht)' AFTER id,
  ADD COLUMN payment_options VARCHAR(10) NOT NULL DEFAULT 'external' COMMENT 'external | invoice | online | both',
  ADD COLUMN tax_rate DECIMAL(5,2) NULL COMMENT 'im Preis enthaltene USt. in Prozent',
  ADD COLUMN hold_until DATETIME(3) NULL COMMENT 'pending: so lange ist der Raum für die Online-Zahlung gehalten',
  MODIFY COLUMN status VARCHAR(20) NOT NULL DEFAULT 'requested' COMMENT 'requested | pending | confirmed | declined | cancelled | expired',
  ADD CONSTRAINT fk_room_bookings_order_item FOREIGN KEY (id) REFERENCES order_items (id) ON DELETE CASCADE,
  DROP FOREIGN KEY fk_room_requests_user,
  DROP INDEX fk_room_requests_user,
  DROP INDEX ux_room_requests_number,
  DROP INDEX ux_room_requests_token,
  DROP COLUMN number, DROP COLUMN access_token, DROP COLUMN first_name, DROP COLUMN last_name, DROP COLUMN company,
  DROP COLUMN email, DROP COLUMN phone, DROP COLUMN message, DROP COLUMN price_cents, DROP COLUMN currency, DROP COLUMN staff_note,
  DROP COLUMN lang, DROP COLUMN source, DROP COLUMN privacy_accepted_at, DROP COLUMN updated_by_user_id,
  RENAME TO room_bookings;
