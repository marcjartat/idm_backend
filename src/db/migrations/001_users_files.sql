-- Kern: Benutzer:innen (werden nie gelöscht, nur deaktiviert)
CREATE TABLE users (
  id          CHAR(36)     NOT NULL PRIMARY KEY,
  name        VARCHAR(200) NOT NULL,
  email       VARCHAR(320) NOT NULL,
  is_active   TINYINT(1)   NOT NULL DEFAULT 1,
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Platzhalter, bis es eine Anmeldung gibt
INSERT INTO users (id, name, email)
VALUES ('00000000-0000-4000-8000-000000000001', 'Demo-Benutzer', 'demo@example.test');

-- Kern: gemeinsame Dateiablage für alle Module (Bilder, Nachweise, Zertifikate …)
CREATE TABLE files (
  id                  CHAR(36)        NOT NULL PRIMARY KEY,
  storage_key         VARCHAR(500)    NOT NULL,
  original_name       VARCHAR(255)    NOT NULL,
  mime_type           VARCHAR(100)    NOT NULL,
  size_bytes          BIGINT UNSIGNED NOT NULL,
  width               INT UNSIGNED    NULL,
  height              INT UNSIGNED    NULL,
  checksum            CHAR(64)        NOT NULL COMMENT 'SHA-256',
  title               VARCHAR(255)    NULL,
  copyright           VARCHAR(255)    NULL COMMENT 'nur an der Datei, nie überschrieben',
  alt_text            VARCHAR(500)    NULL,
  caption             VARCHAR(500)    NULL,
  created_by_user_id  CHAR(36)        NULL,
  created_at          DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_files_storage_key (storage_key),
  KEY ix_files_checksum (checksum),
  CONSTRAINT fk_files_created_by FOREIGN KEY (created_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
