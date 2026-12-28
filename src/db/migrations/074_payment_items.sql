-- Welche Positionen eine Zahlung deckt, mit Betrag: Ein Auftrag kann in mehreren Teilen bezahlt werden
CREATE TABLE IF NOT EXISTS payment_items (
  payment_id CHAR(36) NOT NULL,
  order_item_id CHAR(36) NOT NULL,
  amount_cents INT NOT NULL,
  PRIMARY KEY (payment_id, order_item_id),
  KEY ix_payment_items_item (order_item_id),
  CONSTRAINT fk_payment_items_payment FOREIGN KEY (payment_id) REFERENCES payments (id) ON DELETE CASCADE,
  CONSTRAINT fk_payment_items_item FOREIGN KEY (order_item_id) REFERENCES order_items (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Bisher hat jeder Auftrag genau eine Position. Lässt sich wiederholen.
INSERT INTO payment_items (payment_id, order_item_id, amount_cents)
  SELECT p.id, oi.id, p.amount_cents FROM payments p JOIN order_items oi ON oi.order_id = p.order_id
    LEFT JOIN payment_items x ON x.payment_id = p.id WHERE x.payment_id IS NULL;
