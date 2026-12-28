-- Was jetzt beim Auftrag steht, fällt bei der Buchung weg. Eine einzige Änderung, also ganz oder gar nicht:
-- Fehlt zu einer Buchung die Position, scheitert der Verweis und nichts geht verloren.
ALTER TABLE bookings
  ADD CONSTRAINT fk_bookings_order_item FOREIGN KEY (id) REFERENCES order_items (id) ON DELETE CASCADE,
  DROP FOREIGN KEY fk_bookings_user,
  DROP FOREIGN KEY fk_bookings_voucher,
  DROP INDEX uq_bookings_number,
  DROP INDEX uq_bookings_token,
  DROP INDEX ix_bookings_email,
  DROP INDEX fk_bookings_user,
  DROP INDEX ix_bookings_voucher,
  DROP COLUMN number, DROP COLUMN access_token, DROP COLUMN salutation, DROP COLUMN first_name, DROP COLUMN last_name,
  DROP COLUMN email, DROP COLUMN phone, DROP COLUMN company, DROP COLUMN street, DROP COLUMN postal_code, DROP COLUMN city,
  DROP COLUMN country, DROP COLUMN vat_id, DROP COLUMN message, DROP COLUMN internal_note, DROP COLUMN user_id,
  DROP COLUMN currency, DROP COLUMN total_cents, DROP COLUMN voucher_id, DROP COLUMN voucher_code, DROP COLUMN voucher_cents,
  DROP COLUMN payment_method, DROP COLUMN payment_provider, DROP COLUMN payment_status, DROP COLUMN paid_at,
  DROP COLUMN terms_accepted_at, DROP COLUMN privacy_accepted_at, DROP COLUMN source, DROP COLUMN lang;
