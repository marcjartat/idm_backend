-- Buchen nur mit Anzahl (z. B. Tickets für einen Ball): keine Namen je Person.

-- Angaben je Person: names = Namen aller Teilnehmenden, quantity = nur die Anzahl
ALTER TABLE event_booking            ADD COLUMN participant_mode VARCHAR(20) NOT NULL DEFAULT 'names' COMMENT 'names | quantity' AFTER price_fixed_at;
ALTER TABLE event_occurrence_booking ADD COLUMN participant_mode VARCHAR(20) NOT NULL DEFAULT 'names' COMMENT 'names | quantity' AFTER price_fixed_at;

-- Belegte Plätze einer Buchung. Bei Namen = Zahl der Teilnehmenden, sonst die gewählte Anzahl.
ALTER TABLE bookings ADD COLUMN quantity INT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'Plätze bzw. Tickets' AFTER status;
UPDATE bookings b SET quantity = (SELECT COUNT(*) FROM booking_participants p WHERE p.booking_id = b.id)
 WHERE EXISTS (SELECT 1 FROM booking_participants p WHERE p.booking_id = b.id);

-- Wie viele Personen bzw. Tickets eine Position abdeckt (für die Neuberechnung bei der Bestätigung)
ALTER TABLE booking_items ADD COLUMN persons INT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'Personen bzw. Tickets dieser Position' AFTER quantity;
