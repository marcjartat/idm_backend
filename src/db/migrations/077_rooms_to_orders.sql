-- Aus jeder Raumanfrage wird ein Auftrag mit derselben id, Nummer und demselben Link, dazu eine Position mit der id
-- der Anfrage. Bisher wurde außerhalb abgerechnet, das bleibt für sie so. Lässt sich wiederholen.
INSERT INTO orders (id, number, access_token, first_name, last_name, email, phone, company, message, internal_note, currency, total_cents,
    payment_method, payment_status, privacy_accepted_at, source, lang, updated_by_user_id, created_at, updated_at)
  SELECT r.id, r.number, r.access_token, r.first_name, r.last_name, r.email, r.phone, r.company, r.message, r.staff_note, r.currency, r.price_cents,
    'external', 'none', r.privacy_accepted_at, r.source, r.lang, r.updated_by_user_id, r.created_at, r.updated_at
  FROM room_requests r LEFT JOIN orders x ON x.id = r.id WHERE x.id IS NULL;

INSERT INTO order_items (id, order_id, kind, label, total_cents, created_at)
  SELECT r.id, r.id, 'room', COALESCE(l.name, c.name), r.price_cents, r.created_at
  FROM room_requests r LEFT JOIN locations l ON l.id = r.location_id LEFT JOIN room_combinations c ON c.id = r.combination_id
    LEFT JOIN order_items x ON x.id = r.id WHERE x.id IS NULL;
