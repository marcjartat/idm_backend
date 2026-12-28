-- Positionen eines Auftrags. Das Modul der Position führt die Einzelheiten in seiner eigenen Tabelle unter
-- derselben id, z. B. kind = booking → bookings.id. label und total_cents stehen hier, damit der Auftrag auch
-- dann lesbar und rechenbar bleibt, wenn das Modul ausgeschaltet ist.
CREATE TABLE order_items (
  id           CHAR(36)      NOT NULL PRIMARY KEY,
  order_id     CHAR(36)      NOT NULL,
  kind         VARCHAR(20)   NOT NULL COMMENT 'Art der Position = Modul, z. B. booking',
  label        VARCHAR(255)  NOT NULL COMMENT 'Bezeichnung zum Zeitpunkt des Auftrags',
  total_cents  INT           NULL COMMENT 'NULL = Preis offen (auf Anfrage)',
  sort_order   INT           NOT NULL DEFAULT 0,
  created_at   DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_order_items_order (order_id, sort_order),
  KEY ix_order_items_kind (kind),
  CONSTRAINT fk_order_items_order FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
