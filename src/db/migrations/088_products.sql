-- Produkte (Modul products): Ware, Leihgegenstand oder Dienstleistung, Preise wie bei den Terminen, und wo sie als Zusatz angeboten werden.
CREATE TABLE IF NOT EXISTS product_groups (
  id         CHAR(36)     NOT NULL PRIMARY KEY,
  label      VARCHAR(100) NOT NULL,
  label_tr   TEXT         NULL COMMENT 'Übersetzungen als JSON',
  sort_order INT          NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS products (
  id                 CHAR(36)     NOT NULL PRIMARY KEY,
  group_id           CHAR(36)     NULL,
  name               VARCHAR(200) NOT NULL,
  text               TEXT         NULL,
  image_file_id      CHAR(36)     NULL,
  kind               VARCHAR(20)  NOT NULL COMMENT 'goods | loan | service',
  stock              INT UNSIGNED NULL COMMENT 'NULL = unbegrenzt; Ware: insgesamt, sonst gleichzeitig',
  booking_mode       VARCHAR(20)  NOT NULL DEFAULT 'direct' COMMENT 'direct | request',
  counting           VARCHAR(20)  NOT NULL DEFAULT 'choice' COMMENT 'choice | once | persons',
  max_quantity       INT UNSIGNED NULL,
  is_active          TINYINT(1)   NOT NULL DEFAULT 1,
  sort_order         INT          NOT NULL DEFAULT 0,
  created_by_user_id CHAR(36)     NULL,
  updated_by_user_id CHAR(36)     NULL,
  created_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_products_group FOREIGN KEY (group_id) REFERENCES product_groups (id) ON DELETE SET NULL,
  CONSTRAINT fk_products_image FOREIGN KEY (image_file_id) REFERENCES files (id),
  CONSTRAINT fk_products_created_by FOREIGN KEY (created_by_user_id) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_products_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS product_translations (
  product_id         CHAR(36)     NOT NULL,
  lang               VARCHAR(5)   NOT NULL,
  name               VARCHAR(200) NULL,
  text               TEXT         NULL,
  updated_by_user_id CHAR(36)     NULL,
  updated_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (product_id, lang),
  CONSTRAINT fk_product_translations_product FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE CASCADE,
  CONSTRAINT fk_product_translations_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS product_pricing (
  product_id CHAR(36)    NOT NULL PRIMARY KEY,
  mode       VARCHAR(20) NOT NULL COMMENT 'prices | free | on_request',
  display    VARCHAR(10) NOT NULL DEFAULT 'all',
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_product_pricing_product FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS product_prices (
  id                 CHAR(36)     NOT NULL PRIMARY KEY,
  product_id         CHAR(36)     NOT NULL,
  price_group_id     CHAR(36)     NOT NULL,
  unit               VARCHAR(10)  NOT NULL COMMENT 'piece | hour | day | flat',
  amount_cents       INT UNSIGNED NOT NULL COMMENT 'brutto',
  tax_rate           DECIMAL(5,2) NOT NULL COMMENT 'Prozent',
  is_public          TINYINT(1)   NOT NULL DEFAULT 1,
  is_from            TINYINT(1)   NOT NULL DEFAULT 0,
  location_id        CHAR(36)     NULL,
  booking_from       DATE         NULL,
  booking_until      DATE         NULL,
  booking_until_days INT UNSIGNED NULL,
  date_from          DATE         NULL,
  date_until         DATE         NULL,
  note               VARCHAR(255) NULL,
  note_tr            TEXT         NULL,
  sort_order         INT          NOT NULL DEFAULT 0,
  KEY ix_product_prices_product (product_id, sort_order),
  CONSTRAINT fk_product_prices_product FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE CASCADE,
  CONSTRAINT fk_product_prices_group FOREIGN KEY (price_group_id) REFERENCES price_groups (id),
  CONSTRAINT fk_product_prices_location FOREIGN KEY (location_id) REFERENCES locations (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Wo ein Produkt als Zusatz angeboten wird; genau eine der vier Spalten ist gesetzt
CREATE TABLE IF NOT EXISTS product_offers (
  id             CHAR(36)     NOT NULL PRIMARY KEY,
  product_id     CHAR(36)     NOT NULL,
  event_id       CHAR(36)     NULL,
  occurrence_id  CHAR(36)     NULL,
  location_id    CHAR(36)     NULL,
  combination_id CHAR(36)     NULL,
  mode           VARCHAR(20)  NOT NULL COMMENT 'optional | preselected | required | none (hier nicht anbieten)',
  per            VARCHAR(20)  NOT NULL DEFAULT 'booking' COMMENT 'booking | person',
  until_days     INT UNSIGNED NULL COMMENT 'wählbar bis so viele Tage vor Beginn',
  sort_order     INT          NOT NULL DEFAULT 0,
  UNIQUE KEY uq_product_offers_event (event_id, product_id),
  UNIQUE KEY uq_product_offers_occurrence (occurrence_id, product_id),
  UNIQUE KEY uq_product_offers_location (location_id, product_id),
  UNIQUE KEY uq_product_offers_combination (combination_id, product_id),
  CONSTRAINT fk_product_offers_product FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE CASCADE,
  CONSTRAINT fk_product_offers_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE,
  CONSTRAINT fk_product_offers_occurrence FOREIGN KEY (occurrence_id) REFERENCES event_occurrences (id) ON DELETE CASCADE,
  CONSTRAINT fk_product_offers_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE,
  CONSTRAINT fk_product_offers_combination FOREIGN KEY (combination_id) REFERENCES room_combinations (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
