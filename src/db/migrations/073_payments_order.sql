-- Zahlungen gehören zum Auftrag statt zur Buchung (gleiche id, siehe 070)
ALTER TABLE payments
  DROP FOREIGN KEY fk_payments_booking,
  RENAME COLUMN booking_id TO order_id,
  RENAME INDEX ix_payments_booking TO ix_payments_order,
  ADD CONSTRAINT fk_payments_order FOREIGN KEY (order_id) REFERENCES orders (id);
