-- Preisart „Abrechnung außerhalb“: Preis nur als Information (z. B. Inhaltsfeld), keine Beträge in Buchung,
-- Mails und PDF, keine Zahlung über das System. Buchungen merken sich das als payment_method 'external'.
ALTER TABLE event_pricing MODIFY mode ENUM('prices', 'free', 'on_request', 'external') NOT NULL;
ALTER TABLE event_occurrence_pricing MODIFY mode ENUM('prices', 'free', 'on_request', 'external') NOT NULL;
