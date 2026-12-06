-- Anmeldung, Sitzungen und Rechte je Bereich (Modul)

ALTER TABLE users
  ADD COLUMN password_hash   VARCHAR(255) NULL COMMENT 'scrypt; NULL = noch kein Passwort gesetzt (eingeladen)' AFTER email,
  ADD COLUMN is_admin        TINYINT(1)   NOT NULL DEFAULT 0 COMMENT 'darf alles, auch Benutzer und Module' AFTER password_hash,
  ADD COLUMN failed_logins   INT UNSIGNED NOT NULL DEFAULT 0 AFTER is_admin,
  ADD COLUMN locked_until    DATETIME(3)  NULL AFTER failed_logins,
  ADD COLUMN last_login_at   DATETIME(3)  NULL AFTER locked_until,
  ADD COLUMN password_changed_at DATETIME(3) NULL AFTER last_login_at,
  ADD COLUMN created_by_user_id CHAR(36)  NULL AFTER password_changed_at;

-- Der Platzhalter aus Migration 001 bleibt als Urheber alter Einträge erhalten, kann sich aber nicht anmelden
UPDATE users SET is_active = 0 WHERE id = '00000000-0000-4000-8000-000000000001' AND password_hash IS NULL;

-- Rechte je Bereich: read = ansehen, write = ansehen und ändern. Kein Eintrag = kein Zugriff.
CREATE TABLE user_permissions (
  user_id  CHAR(36)    NOT NULL,
  area     VARCHAR(40) NOT NULL,
  level    VARCHAR(5)  NOT NULL COMMENT 'read | write',
  PRIMARY KEY (user_id, area),
  CONSTRAINT fk_user_permissions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Sitzungen; gespeichert wird nur der Hash des Cookies
CREATE TABLE user_sessions (
  id            CHAR(64)     NOT NULL COMMENT 'SHA-256 des Tokens im Cookie',
  user_id       CHAR(36)     NOT NULL,
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_seen_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at    DATETIME(3)  NOT NULL COMMENT 'spätestens hier endet die Sitzung (absolut)',
  ip            VARCHAR(45)  NULL,
  user_agent    VARCHAR(255) NULL,
  PRIMARY KEY (id),
  KEY ix_user_sessions_user (user_id),
  CONSTRAINT fk_user_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Links zum Passwort-Setzen (Einladung) und Zurücksetzen; gespeichert wird nur der Hash
CREATE TABLE user_tokens (
  id          CHAR(64)     NOT NULL COMMENT 'SHA-256 des Tokens im Link',
  user_id     CHAR(36)     NOT NULL,
  purpose     VARCHAR(10)  NOT NULL COMMENT 'invite | reset',
  expires_at  DATETIME(3)  NOT NULL,
  used_at     DATETIME(3)  NULL,
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_user_tokens_user (user_id),
  CONSTRAINT fk_user_tokens_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
