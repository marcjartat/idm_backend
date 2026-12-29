-- Preislisten für Räume wie bei den Terminen: Preisart und Preiszeilen mit Preisgruppen, je Ort oder Kombination.
-- Dazu die Preiszeilen einer Raumbuchung, so wie sie beim Buchen galten.
CREATE TABLE IF NOT EXISTS room_pricing (
  id                 CHAR(36)     NOT NULL PRIMARY KEY,
  location_id        CHAR(36)     NULL,
  combination_id     CHAR(36)     NULL,
  mode               VARCHAR(20)  NOT NULL COMMENT 'prices | free | on_request',
  for_inner          TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '1 = gilt auch für Räume darin ohne eigene Preise',
  updated_by_user_id CHAR(36)     NULL,
  updated_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_room_pricing_location (location_id),
  UNIQUE KEY uq_room_pricing_combination (combination_id),
  CONSTRAINT fk_room_pricing_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE,
  CONSTRAINT fk_room_pricing_combination FOREIGN KEY (combination_id) REFERENCES room_combinations (id) ON DELETE CASCADE,
  CONSTRAINT fk_room_pricing_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS room_prices (
  id                 CHAR(36)      NOT NULL PRIMARY KEY,
  pricing_id         CHAR(36)      NOT NULL,
  price_group_id     CHAR(36)      NOT NULL,
  unit               VARCHAR(10)   NOT NULL COMMENT 'hour | day | flat (ganze Buchung) | person (je Person und Tag)',
  amount_cents       INT UNSIGNED  NOT NULL COMMENT 'brutto',
  tax_rate           DECIMAL(5,2)  NOT NULL COMMENT 'Prozent',
  is_public          TINYINT(1)    NOT NULL DEFAULT 1,
  weekdays           VARCHAR(7)    NULL COMMENT 'z. B. 67 = Sa und So, NULL = alle',
  time_from          TIME          NULL COMMENT 'gilt nur zwischen diesen Uhrzeiten',
  time_until         TIME          NULL,
  length_unit        VARCHAR(5)    NULL COMMENT 'hour | day: Einheit von length_from und length_until',
  length_from        DECIMAL(6,2)  NULL COMMENT 'gilt ab dieser Dauer der ganzen Buchung',
  length_until       DECIMAL(6,2)  NULL,
  booking_from       DATE          NULL,
  booking_until      DATE          NULL,
  booking_until_days INT UNSIGNED  NULL,
  date_from          DATE          NULL COMMENT 'Saison: gilt für Tage ab',
  date_until         DATE          NULL,
  note               VARCHAR(255)  NULL,
  note_tr            TEXT          NULL COMMENT 'Übersetzungen von note als JSON',
  sort_order         INT           NOT NULL DEFAULT 0,
  KEY ix_room_prices_pricing (pricing_id, sort_order),
  CONSTRAINT fk_room_prices_pricing FOREIGN KEY (pricing_id) REFERENCES room_pricing (id) ON DELETE CASCADE,
  CONSTRAINT fk_room_prices_group FOREIGN KEY (price_group_id) REFERENCES price_groups (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Ohne Zeilen gilt der vereinbarte Preis als eine Zeile mit room_bookings.tax_rate
CREATE TABLE IF NOT EXISTS room_booking_prices (
  booking_id         CHAR(36)      NOT NULL,
  sort_order         INT           NOT NULL,
  label              VARCHAR(300)  NOT NULL COMMENT 'in der Sprache des Auftrags',
  unit               VARCHAR(10)   NOT NULL,
  quantity           DECIMAL(10,2) NOT NULL COMMENT 'Stunden, Tage, Personen × Tage oder 1',
  amount_cents       INT UNSIGNED  NOT NULL COMMENT 'je Einheit, brutto',
  total_cents        INT UNSIGNED  NOT NULL,
  tax_rate           DECIMAL(5,2)  NOT NULL,
  PRIMARY KEY (booking_id, sort_order),
  CONSTRAINT fk_room_booking_prices_booking FOREIGN KEY (booking_id) REFERENCES room_bookings (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
