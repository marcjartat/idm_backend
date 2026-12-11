-- Modul series: Reihen gleichartiger Veranstaltungen (z. B. alle Ausgaben einer Schulung).
-- Eine Veranstaltung gehört zu höchstens einer Reihe. Name übersetzbar, Schlüssel für Filter (?series=…).

CREATE TABLE event_series (
  id                  CHAR(36)      NOT NULL PRIMARY KEY,
  series_key          VARCHAR(64)   NOT NULL COMMENT 'für Filter in API und Widget, z. B. servicetechnik-intensiv',
  name                VARCHAR(150)  NOT NULL,
  is_active           TINYINT(1)    NOT NULL DEFAULT 1,
  sort_order          INT           NOT NULL DEFAULT 0,
  updated_by_user_id  CHAR(36)      NULL,
  created_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_event_series_key (series_key),
  CONSTRAINT fk_event_series_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE event_series_translations (
  series_id          CHAR(36)      NOT NULL,
  lang               VARCHAR(10)   NOT NULL,
  name               VARCHAR(150)  NULL,
  updated_by_user_id CHAR(36)      NULL,
  updated_at         DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (series_id, lang),
  CONSTRAINT fk_event_series_translations_series FOREIGN KEY (series_id) REFERENCES event_series (id) ON DELETE CASCADE,
  CONSTRAINT fk_event_series_translations_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE event_series_members (
  event_id   CHAR(36) NOT NULL PRIMARY KEY,
  series_id  CHAR(36) NOT NULL,
  KEY ix_event_series_members_series (series_id),
  CONSTRAINT fk_event_series_members_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE,
  CONSTRAINT fk_event_series_members_series FOREIGN KEY (series_id) REFERENCES event_series (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
