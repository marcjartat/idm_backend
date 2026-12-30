-- Warenkorb: Aufträge mit mehreren Positionen und Produkte, die einzeln verkauft werden.

ALTER TABLE orders
  ADD COLUMN cart_id CHAR(36) NULL COMMENT 'gemeinsam abgeschickte Aufträge',
  ADD COLUMN pay_options VARCHAR(10) NULL COMMENT 'invoice | online | both; gesetzt = Zahlung und Storno führt der Auftrag (orders/flow), sonst das Modul seiner Position',
  ADD KEY ix_orders_cart (cart_id);

ALTER TABLE order_items
  ADD COLUMN access_token CHAR(43) NULL COMMENT 'eigene Seite der Position in einem Auftrag mit mehreren',
  ADD COLUMN ended_at DATETIME(3) NULL COMMENT 'storniert, während der Auftrag weiterläuft: zählt nicht mehr zur Summe',
  ADD UNIQUE KEY uq_order_items_token (access_token);

ALTER TABLE products ADD COLUMN sell_single TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'auch einzeln zu kaufen bzw. auszuleihen' AFTER booking_mode;

CREATE TABLE IF NOT EXISTS product_settings (
  id                 TINYINT      NOT NULL PRIMARY KEY,
  payment_options    VARCHAR(10)  NOT NULL DEFAULT 'invoice' COMMENT 'invoice | online | both, beim Einzelverkauf',
  updated_by_user_id CHAR(36)     NULL,
  updated_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_product_settings_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Einzeln verkaufte bzw. verliehene Produkte; id = Position des Auftrags
CREATE TABLE IF NOT EXISTS product_sales (
  id                CHAR(36)      NOT NULL PRIMARY KEY,
  product_id        CHAR(36)      NULL,
  status            VARCHAR(20)   NOT NULL COMMENT 'requested | pending | confirmed | declined | cancelled | expired',
  quantity          INT UNSIGNED  NOT NULL DEFAULT 1,
  first_date        DATE          NULL COMMENT 'nur Leihgegenstände',
  start_time        TIME          NULL,
  last_date         DATE          NULL,
  end_time          TIME          NULL,
  unit              VARCHAR(10)   NULL,
  units             DECIMAL(10,2) NOT NULL DEFAULT 1 COMMENT 'Tage bzw. Stunden je Stück',
  unit_amount_cents INT           NULL COMMENT 'brutto',
  tax_rate          DECIMAL(5,2)  NULL,
  price_group_key   VARCHAR(100)  NULL,
  price_group_label VARCHAR(100)  NULL,
  hold_until        DATETIME(3)   NULL,
  reply             TEXT          NULL COMMENT 'Nachricht des Teams an die Person',
  handed_over_at    DATETIME(3)   NULL COMMENT 'übergeben bzw. ausgegeben',
  returned_at       DATETIME(3)   NULL,
  created_at        DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at        DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_product_sales_product (product_id, status),
  CONSTRAINT fk_product_sales_item FOREIGN KEY (id) REFERENCES order_items (id) ON DELETE CASCADE,
  CONSTRAINT fk_product_sales_product FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO site_texts (id, text_key, label, note, text_format, body, is_system, module, sort_order) VALUES
  ('c0de0000-0000-4000-8000-000000000050', 'product_handover', 'Produkte: Übergabe',
   'Bei einzeln verkauften oder verliehenen Produkten: im Warenkorb, auf der Seite des Auftrags und in der Mail. Leer = kein Hinweis.', 'html',
   '<p>Bestellte Produkte geben wir Ihnen vor Ort. Ein Versand ist nicht möglich.</p>', 1, 'products', 300);
INSERT INTO site_text_translations (text_id, lang, body) VALUES
  ('c0de0000-0000-4000-8000-000000000050', 'en', '<p>You receive ordered products on site. We do not ship them.</p>'),
  ('c0de0000-0000-4000-8000-000000000050', 'it', '<p>I prodotti ordinati si ritirano sul posto. Non è prevista la spedizione.</p>'),
  ('c0de0000-0000-4000-8000-000000000050', 'es', '<p>Los productos pedidos se entregan en el lugar. No hacemos envíos.</p>');
