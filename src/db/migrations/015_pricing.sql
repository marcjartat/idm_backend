-- Optionales Modul pricing: Preisgruppen der Instanz und Preislisten je Entität.
-- Eine Preisliste besteht aus einer Preisart (Einstellungstabelle) und Preiszeilen.
-- Mehrere Zeilen können gleichzeitig gelten; je Preisgruppe (und Ort) gewinnt die günstigste.
-- Termine erben die Liste ihrer Veranstaltung; eine eigene Zeile in event_occurrence_pricing
-- bedeutet: eigene Liste, die geerbte gilt dann nicht mehr.
-- IF NOT EXISTS: nach einem Abbruch gefahrlos wiederholbar.

CREATE TABLE IF NOT EXISTS price_groups (
  id                 CHAR(36)     NOT NULL PRIMARY KEY,
  label              VARCHAR(100) NOT NULL COMMENT 'z. B. Standard, Partner, Mitglied',
  slug               VARCHAR(100) NOT NULL COMMENT 'Schlüssel für API und spätere Regeln',
  description        VARCHAR(255) NULL COMMENT 'intern, z. B. wer in diese Gruppe fällt',
  sort_order         INT          NOT NULL DEFAULT 0,
  is_active          TINYINT(1)   NOT NULL DEFAULT 1,
  created_by_user_id CHAR(36)     NULL,
  updated_by_user_id CHAR(36)     NULL,
  created_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_price_groups_slug (slug),
  CONSTRAINT fk_price_groups_created_by FOREIGN KEY (created_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_price_groups_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO price_groups (id, label, slug, sort_order)
SELECT UUID(), 'Standard', 'standard', 10 FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM price_groups);

-- Preisart einer Veranstaltung. Keine Zeile = keine Angabe.
CREATE TABLE IF NOT EXISTS event_pricing (
  event_id   CHAR(36)    NOT NULL PRIMARY KEY,
  mode       ENUM('prices', 'free', 'on_request') NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_event_pricing_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS event_prices (
  id                 CHAR(36)     NOT NULL PRIMARY KEY,
  event_id           CHAR(36)     NOT NULL,
  price_group_id     CHAR(36)     NOT NULL,
  unit               ENUM('piece', 'hour', 'day', 'flat') NOT NULL COMMENT 'piece = je Person, flat = je Buchung',
  amount_cents       INT UNSIGNED NOT NULL COMMENT 'brutto',
  tax_rate           DECIMAL(5,2) NOT NULL COMMENT 'Prozent',
  is_public          TINYINT(1)   NOT NULL DEFAULT 1,
  location_id        CHAR(36)     NULL COMMENT 'gilt nur für diesen Ort samt Unterorten (Raum, Bereich, Online)',
  booking_from       DATE         NULL COMMENT 'buchbar ab (Datum in der Zeitzone des Termins)',
  booking_until      DATE         NULL COMMENT 'buchbar bis einschließlich',
  booking_until_days INT UNSIGNED NULL COMMENT 'buchbar bis so viele Tage vor dem ersten Tag',
  date_from          DATE         NULL COMMENT 'gilt für Termine, die ab diesem Tag beginnen',
  date_until         DATE         NULL COMMENT 'gilt für Termine, die bis zu diesem Tag beginnen',
  note               VARCHAR(255) NULL,
  sort_order         INT          NOT NULL DEFAULT 0,
  KEY ix_event_prices_event (event_id, sort_order),
  KEY ix_event_prices_group (price_group_id),
  KEY ix_event_prices_location (location_id),
  CONSTRAINT fk_event_prices_event    FOREIGN KEY (event_id)       REFERENCES events (id) ON DELETE CASCADE,
  CONSTRAINT fk_event_prices_group    FOREIGN KEY (price_group_id) REFERENCES price_groups (id),
  CONSTRAINT fk_event_prices_location FOREIGN KEY (location_id)    REFERENCES locations (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Eigene Preisliste eines Termins. Keine Zeile = Liste der Veranstaltung gilt.
CREATE TABLE IF NOT EXISTS event_occurrence_pricing (
  occurrence_id CHAR(36)    NOT NULL PRIMARY KEY,
  mode          ENUM('prices', 'free', 'on_request') NOT NULL,
  updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_eo_pricing_occurrence FOREIGN KEY (occurrence_id) REFERENCES event_occurrences (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS event_occurrence_prices (
  id                 CHAR(36)     NOT NULL PRIMARY KEY,
  occurrence_id      CHAR(36)     NOT NULL,
  price_group_id     CHAR(36)     NOT NULL,
  unit               ENUM('piece', 'hour', 'day', 'flat') NOT NULL,
  amount_cents       INT UNSIGNED NOT NULL,
  tax_rate           DECIMAL(5,2) NOT NULL,
  is_public          TINYINT(1)   NOT NULL DEFAULT 1,
  location_id        CHAR(36)     NULL,
  booking_from       DATE         NULL,
  booking_until      DATE         NULL,
  booking_until_days INT UNSIGNED NULL,
  date_from          DATE         NULL,
  date_until         DATE         NULL,
  note               VARCHAR(255) NULL,
  sort_order         INT          NOT NULL DEFAULT 0,
  KEY ix_eo_prices_occurrence (occurrence_id, sort_order),
  KEY ix_eo_prices_group (price_group_id),
  KEY ix_eo_prices_location (location_id),
  CONSTRAINT fk_eo_prices_occurrence FOREIGN KEY (occurrence_id)  REFERENCES event_occurrences (id) ON DELETE CASCADE,
  CONSTRAINT fk_eo_prices_group      FOREIGN KEY (price_group_id) REFERENCES price_groups (id),
  CONSTRAINT fk_eo_prices_location   FOREIGN KEY (location_id)    REFERENCES locations (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
