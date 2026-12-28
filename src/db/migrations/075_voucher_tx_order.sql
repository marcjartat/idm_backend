-- Kontobuch der Gutscheine: Einlösungen gehören zum Auftrag statt zur Buchung (gleiche id, siehe 070)
ALTER TABLE voucher_transactions
  DROP FOREIGN KEY fk_voucher_tx_booking,
  RENAME COLUMN booking_id TO order_id,
  RENAME INDEX ix_voucher_tx_booking TO ix_voucher_tx_order,
  ADD CONSTRAINT fk_voucher_tx_order FOREIGN KEY (order_id) REFERENCES orders (id);
