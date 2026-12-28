-- Rechnungen gehören zum Auftrag statt zur Buchung (gleiche id, siehe 070) und heißen neutral.
-- Eine einzige Änderung: ganz oder gar nicht.
ALTER TABLE invoices
  DROP FOREIGN KEY fk_invoices_booking,
  RENAME COLUMN booking_id TO order_id,
  RENAME COLUMN booking_number TO order_number,
  RENAME COLUMN event_title TO title,
  RENAME INDEX ix_invoices_booking TO ix_invoices_order,
  ADD CONSTRAINT fk_invoices_order FOREIGN KEY (order_id) REFERENCES orders (id);
