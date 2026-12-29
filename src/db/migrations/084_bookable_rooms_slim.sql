-- Preise stehen jetzt in room_pricing und room_prices (081, 082)
ALTER TABLE bookable_rooms DROP COLUMN price_day_cents, DROP COLUMN price_hour_cents;
