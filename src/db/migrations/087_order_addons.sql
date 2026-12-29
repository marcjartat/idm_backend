-- Zusätze zu einer Position eines Auftrags (z. B. Mittagessen zum Seminar, Beamer zum Saal). Die Angaben sind eine Abschrift
-- vom Zeitpunkt der Buchung und bleiben lesbar, auch wenn das Modul „Produkte“ aus ist.
CREATE TABLE IF NOT EXISTS order_addons (
  id                CHAR(36)      NOT NULL PRIMARY KEY,
  item_id           CHAR(36)      NOT NULL,
  participant_id    CHAR(36)      NULL COMMENT 'nur für diese Person der Buchung',
  product_id        CHAR(36)      NULL,
  label             VARCHAR(255)  NOT NULL COMMENT 'in der Sprache des Auftrags',
  quantity          INT UNSIGNED  NOT NULL DEFAULT 1,
  by_persons        TINYINT(1)    NOT NULL DEFAULT 0 COMMENT '1 = Menge folgt der Personenzahl',
  unit              VARCHAR(10)   NULL COMMENT 'piece | hour | day | flat, NULL = ohne Preis',
  units             DECIMAL(10,2) NOT NULL DEFAULT 1 COMMENT 'Tage bzw. Stunden je Stück',
  unit_amount_cents INT           NULL COMMENT 'brutto',
  total_cents       INT           NULL COMMENT 'NULL = kein Betrag bzw. Preis offen',
  tax_rate          DECIMAL(5,2)  NULL,
  price_group_key   VARCHAR(100)  NULL,
  price_group_label VARCHAR(100)  NULL,
  status            VARCHAR(20)   NOT NULL DEFAULT 'active' COMMENT 'active | requested | declined | cancelled',
  sort_order        INT           NOT NULL DEFAULT 0,
  created_at        DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_order_addons_item (item_id, sort_order),
  KEY ix_order_addons_product (product_id, status),
  CONSTRAINT fk_order_addons_item FOREIGN KEY (item_id) REFERENCES order_items (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
