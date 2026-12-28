-- Belegung (Modul room-booking): Räume von Hand sperren, laute Nachbarräume. Termine belegen ihre Orte ohne eigene Tabelle.
CREATE TABLE room_blocks (
  id                  CHAR(36)      NOT NULL PRIMARY KEY,
  reason              VARCHAR(255)  NOT NULL,
  first_date          DATE          NOT NULL,
  start_time          TIME          NULL COMMENT 'NULL = ab Tagesbeginn',
  last_date           DATE          NOT NULL,
  end_time            TIME          NULL COMMENT 'NULL = bis Tagesende',
  created_by_user_id  CHAR(36)      NULL,
  updated_by_user_id  CHAR(36)      NULL,
  created_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_room_blocks_dates (first_date, last_date),
  CONSTRAINT fk_room_blocks_created_by FOREIGN KEY (created_by_user_id) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_room_blocks_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE room_block_locations (
  block_id     CHAR(36)  NOT NULL,
  location_id  CHAR(36)  NOT NULL,
  PRIMARY KEY (block_id, location_id),
  KEY ix_room_block_locations_location (location_id),
  CONSTRAINT fk_room_block_locations_block FOREIGN KEY (block_id) REFERENCES room_blocks (id) ON DELETE CASCADE,
  CONSTRAINT fk_room_block_locations_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE room_noise_pairs (
  location_id        CHAR(36)     NOT NULL,
  other_location_id  CHAR(36)     NOT NULL COMMENT 'die größere der beiden ids, damit jedes Paar nur einmal vorkommt',
  created_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (location_id, other_location_id),
  KEY ix_room_noise_pairs_other (other_location_id),
  CONSTRAINT fk_room_noise_pairs_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE,
  CONSTRAINT fk_room_noise_pairs_other FOREIGN KEY (other_location_id) REFERENCES locations (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
