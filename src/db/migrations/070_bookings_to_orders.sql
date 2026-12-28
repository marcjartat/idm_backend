-- Aus jeder Buchung wird ein Auftrag mit derselben id, Nummer und demselben Link, dazu eine Position mit der id
-- der Buchung. Lässt sich wiederholen: schon übernommene Buchungen werden übersprungen.
INSERT INTO orders (id, number, access_token, salutation, first_name, last_name, email, phone, company, street, postal_code, city,
    country, vat_id, message, internal_note, user_id, currency, total_cents, voucher_id, voucher_code, voucher_cents, payment_method,
    payment_provider, payment_status, paid_at, terms_accepted_at, privacy_accepted_at, source, lang, updated_by_user_id, created_at, updated_at)
  SELECT b.id, b.number, b.access_token, b.salutation, b.first_name, b.last_name, b.email, b.phone, b.company, b.street, b.postal_code, b.city,
    b.country, b.vat_id, b.message, b.internal_note, b.user_id, b.currency, b.total_cents, b.voucher_id, b.voucher_code, b.voucher_cents, b.payment_method,
    b.payment_provider, b.payment_status, b.paid_at, b.terms_accepted_at, b.privacy_accepted_at, b.source, b.lang, b.updated_by_user_id, b.created_at, b.updated_at
  FROM bookings b LEFT JOIN orders x ON x.id = b.id WHERE x.id IS NULL;

INSERT INTO order_items (id, order_id, kind, label, total_cents, created_at)
  SELECT b.id, b.id, 'booking', e.title, b.total_cents, b.created_at
  FROM bookings b JOIN events e ON e.id = b.event_id LEFT JOIN order_items x ON x.id = b.id WHERE x.id IS NULL;
