-- Termine einer Veranstaltung. Ein Termin besteht aus einem oder mehreren Tagen (sessions);
-- mehrere Zeitblöcke an einem Tag sind mehrere Zeilen. Zeiten sind lokale Zeiten in der
-- Zeitzone des Termins; starts_at/ends_at (UTC) werden beim Speichern abgeleitet und dienen
-- zum Sortieren, Filtern und für die Fristen.
-- IF NOT EXISTS: nach einem Abbruch gefahrlos wiederholbar.

CREATE TABLE IF NOT EXISTS event_occurrences (
  id                                 CHAR(36)     NOT NULL PRIMARY KEY,
  event_id                           CHAR(36)     NOT NULL,
  status                             VARCHAR(20)  NOT NULL DEFAULT 'draft' COMMENT 'draft | published | cancelled',
  timezone                           VARCHAR(64)  NOT NULL COMMENT 'IANA, z. B. Europe/Vienna',
  capacity                           INT UNSIGNED NULL COMMENT 'NULL = unbegrenzt',
  waitlist_enabled                   TINYINT(1)   NOT NULL DEFAULT 0,
  registration_opens_before_minutes  INT UNSIGNED NULL COMMENT 'NULL = sofort',
  registration_closes_before_minutes INT UNSIGNED NULL COMMENT 'NULL = bis Beginn',
  note                               VARCHAR(500) NULL COMMENT 'öffentlicher Hinweis',
  first_date                         DATE         NULL COMMENT 'abgeleitet: erster Tag (lokal)',
  last_date                          DATE         NULL COMMENT 'abgeleitet: letzter Tag (lokal)',
  starts_at                          DATETIME     NULL COMMENT 'abgeleitet, UTC',
  ends_at                            DATETIME     NULL COMMENT 'abgeleitet, UTC',
  created_by_user_id                 CHAR(36)     NULL,
  updated_by_user_id                 CHAR(36)     NULL,
  created_at                         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at                         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_event_occurrences_event (event_id, starts_at),
  KEY ix_event_occurrences_starts (starts_at),
  CONSTRAINT fk_event_occurrences_event      FOREIGN KEY (event_id)           REFERENCES events (id),
  CONSTRAINT fk_event_occurrences_created_by FOREIGN KEY (created_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_event_occurrences_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Orte des Termins; mehrere für hybride Termine (z. B. Raum und Online)
CREATE TABLE IF NOT EXISTS event_occurrence_locations (
  occurrence_id CHAR(36) NOT NULL,
  location_id   CHAR(36) NOT NULL,
  sort_order    INT      NOT NULL DEFAULT 0,
  PRIMARY KEY (occurrence_id, location_id),
  KEY ix_event_occurrence_locations_location (location_id),
  CONSTRAINT fk_eol_occurrence FOREIGN KEY (occurrence_id) REFERENCES event_occurrences (id) ON DELETE CASCADE,
  CONSTRAINT fk_eol_location   FOREIGN KEY (location_id)   REFERENCES locations (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS event_occurrence_sessions (
  id            CHAR(36)     NOT NULL PRIMARY KEY,
  occurrence_id CHAR(36)     NOT NULL,
  session_date  DATE         NOT NULL,
  time_mode     VARCHAR(10)  NOT NULL DEFAULT 'timed' COMMENT 'timed | all_day | tba',
  start_time    TIME         NULL,
  end_time      TIME         NULL,
  note          VARCHAR(500) NULL,
  sort_order    INT          NOT NULL DEFAULT 0,
  KEY ix_event_occurrence_sessions_occurrence (occurrence_id, sort_order),
  CONSTRAINT fk_eos_occurrence FOREIGN KEY (occurrence_id) REFERENCES event_occurrences (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Eigene Orte eines Tags. Keine Zeile = Orte des Termins gelten.
CREATE TABLE IF NOT EXISTS event_occurrence_session_locations (
  session_id  CHAR(36) NOT NULL,
  location_id CHAR(36) NOT NULL,
  sort_order  INT      NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, location_id),
  KEY ix_eosl_location (location_id),
  CONSTRAINT fk_eosl_session  FOREIGN KEY (session_id)  REFERENCES event_occurrence_sessions (id) ON DELETE CASCADE,
  CONSTRAINT fk_eosl_location FOREIGN KEY (location_id) REFERENCES locations (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Eigene Werte von Inhaltsfeldern je Termin (nur Felder mit child_override), sonst gilt die Veranstaltung
CREATE TABLE IF NOT EXISTS event_occurrence_field_values (
  occurrence_id CHAR(36)    NOT NULL,
  field_id      CHAR(36)    NOT NULL,
  value         MEDIUMTEXT  NOT NULL,
  updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (occurrence_id, field_id),
  KEY ix_eofv_field (field_id),
  CONSTRAINT fk_eofv_occurrence FOREIGN KEY (occurrence_id) REFERENCES event_occurrences (id) ON DELETE CASCADE,
  CONSTRAINT fk_eofv_field      FOREIGN KEY (field_id)      REFERENCES field_definitions (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
