-- Kern: Veranstaltungen. Werte mit default_ werden beim Anlegen eines Termins kopiert.
-- MySQL hat keinen Intervall-Typ: relative Fristen werden in Minuten gespeichert.
CREATE TABLE events (
  id                                          CHAR(36)     NOT NULL PRIMARY KEY,
  slug                                        VARCHAR(200) NOT NULL,
  title                                       VARCHAR(255) NOT NULL,
  summary                                     TEXT         NULL,
  description                                 MEDIUMTEXT   NULL,
  status                                      ENUM('draft','published','archived') NOT NULL DEFAULT 'draft',
  default_duration_minutes                    INT UNSIGNED NULL,
  default_capacity                            INT UNSIGNED NULL COMMENT 'NULL = unbegrenzt',
  default_waitlist_enabled                    TINYINT(1)   NOT NULL DEFAULT 0,
  default_registration_opens_before_minutes   INT UNSIGNED NULL,
  default_registration_closes_before_minutes  INT UNSIGNED NULL,
  created_by_user_id                          CHAR(36)     NULL,
  updated_by_user_id                          CHAR(36)     NULL,
  created_at                                  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at                                  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_events_slug (slug),
  KEY ix_events_status (status),
  CONSTRAINT fk_events_created_by FOREIGN KEY (created_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_events_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Bilder einer Veranstaltung. title/alt_text/caption: NULL = Wert der Datei gilt (live geerbt).
CREATE TABLE event_images (
  id          CHAR(36)     NOT NULL PRIMARY KEY,
  event_id    CHAR(36)     NOT NULL,
  file_id     CHAR(36)     NOT NULL,
  role        ENUM('cover','gallery') NOT NULL DEFAULT 'gallery',
  sort_order  INT          NOT NULL DEFAULT 0,
  title       VARCHAR(255) NULL,
  alt_text    VARCHAR(500) NULL,
  caption     VARCHAR(500) NULL,
  -- MySQL kennt keine Teilindizes: höchstens ein Titelbild je Veranstaltung über eine berechnete Spalte.
  -- RTRIM: MariaDB lehnt CHAR-Spalten in Funktionen einer berechneten Spalte sonst ab (Ergebnis hinge von PAD_CHAR_TO_FULL_LENGTH ab).
  cover_event_id CHAR(36) GENERATED ALWAYS AS (IF(role = 'cover', RTRIM(event_id), NULL)) STORED,
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_event_images_cover (cover_event_id),
  KEY ix_event_images_order (event_id, role, sort_order),
  -- Kein ON DELETE CASCADE: MySQL erlaubt das nicht auf Spalten, aus denen eine STORED-Spalte berechnet wird.
  -- Veranstaltungen werden ohnehin archiviert statt gelöscht.
  CONSTRAINT fk_event_images_event FOREIGN KEY (event_id) REFERENCES events (id),
  CONSTRAINT fk_event_images_file  FOREIGN KEY (file_id)  REFERENCES files (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
