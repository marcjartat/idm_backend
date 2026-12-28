-- Raumbuchung (Modul room-booking), erster Teil: welche Orte einzeln buchbar sind und welche es gemeinsam gibt.
CREATE TABLE bookable_rooms (
  location_id         CHAR(36)     NOT NULL PRIMARY KEY,
  created_by_user_id  CHAR(36)     NULL,
  created_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_bookable_rooms_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE,
  CONSTRAINT fk_bookable_rooms_user FOREIGN KEY (created_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE room_combinations (
  id                  CHAR(36)      NOT NULL PRIMARY KEY,
  name                VARCHAR(255)  NOT NULL,
  capacity            INT           NULL COMMENT 'eigene Angabe, nicht die Summe der Räume',
  is_active           TINYINT(1)    NOT NULL DEFAULT 1,
  created_by_user_id  CHAR(36)      NULL,
  updated_by_user_id  CHAR(36)      NULL,
  created_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_room_combinations_created_by FOREIGN KEY (created_by_user_id) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_room_combinations_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE room_combination_rooms (
  combination_id  CHAR(36)  NOT NULL,
  location_id     CHAR(36)  NOT NULL,
  PRIMARY KEY (combination_id, location_id),
  KEY ix_room_combination_rooms_location (location_id),
  CONSTRAINT fk_room_combination_rooms_combination FOREIGN KEY (combination_id) REFERENCES room_combinations (id) ON DELETE CASCADE,
  CONSTRAINT fk_room_combination_rooms_location FOREIGN KEY (location_id) REFERENCES locations (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE room_combination_translations (
  combination_id      CHAR(36)      NOT NULL,
  lang                VARCHAR(10)   NOT NULL,
  name                VARCHAR(255)  NULL,
  updated_by_user_id  CHAR(36)      NULL,
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (combination_id, lang),
  CONSTRAINT fk_room_combination_tr_combination FOREIGN KEY (combination_id) REFERENCES room_combinations (id) ON DELETE CASCADE,
  CONSTRAINT fk_room_combination_tr_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
