-- Rückkehr nach der Online-Zahlung auf eine andere Seite (z. B. ein eigenes Frontend), statt auf /buchung/:token.
-- Nur Adressen aus BOOKING_RETURN_ORIGINS (.env); gesetzt über POST /api/bookings/:token/payments.
ALTER TABLE payments
  ADD COLUMN return_url VARCHAR(1000) NULL COMMENT 'Rückkehr-Adresse nach der Zahlung (geprüft), sonst Seite der Buchung' AFTER checkout_url;
