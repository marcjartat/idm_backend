-- Merkzettel in der Seitenleiste: eine persönliche Notiz je Person, nur für sie selbst sichtbar.
CREATE TABLE user_notes (
  user_id     CHAR(36)    NOT NULL PRIMARY KEY,
  note        TEXT        NOT NULL,
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_user_notes_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
