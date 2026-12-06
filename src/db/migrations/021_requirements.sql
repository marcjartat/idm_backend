-- Modul requirements: Voraussetzungen (z. B. Kälteschein) und Nachweise je teilnehmender Person.
-- IF NOT EXISTS: nach einem Abbruch gefahrlos wiederholbar.

-- Liste der Voraussetzungen dieser Instanz und was dafür abgefragt wird
CREATE TABLE IF NOT EXISTS requirements (
  id                  CHAR(36)      NOT NULL PRIMARY KEY,
  label               VARCHAR(200)  NOT NULL,
  slug                VARCHAR(100)  NOT NULL,
  description         VARCHAR(1000) NULL COMMENT 'öffentliche Erläuterung',
  ask_confirm         TINYINT(1)    NOT NULL DEFAULT 1 COMMENT 'Bestätigung „erfülle ich“',
  ask_value           TINYINT(1)    NOT NULL DEFAULT 0 COMMENT 'Angabe, z. B. Nummer des Scheins',
  value_label         VARCHAR(100)  NULL,
  ask_file            TINYINT(1)    NOT NULL DEFAULT 0 COMMENT 'Datei als Nachweis',
  is_active           TINYINT(1)    NOT NULL DEFAULT 1,
  sort_order          INT           NOT NULL DEFAULT 0,
  created_by_user_id  CHAR(36)      NULL,
  updated_by_user_id  CHAR(36)      NULL,
  created_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_requirements_slug (slug),
  CONSTRAINT fk_requirements_created_by FOREIGN KEY (created_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_requirements_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Voraussetzungen einer Veranstaltung; Termine übernehmen sie
CREATE TABLE IF NOT EXISTS event_requirements (
  event_id         CHAR(36)          NOT NULL,
  requirement_id   CHAR(36)          NOT NULL,
  timing           VARCHAR(20)       NOT NULL DEFAULT 'booking' COMMENT 'booking = beim Buchen verpflichtend | later = nachreichen',
  due_days_before  SMALLINT UNSIGNED NULL COMMENT 'nur later: Frist in Tagen vor Beginn, NULL = bis Beginn',
  sort_order       INT               NOT NULL DEFAULT 0,
  PRIMARY KEY (event_id, requirement_id),
  KEY ix_event_requirements_requirement (requirement_id),
  CONSTRAINT fk_event_requirements_event       FOREIGN KEY (event_id)       REFERENCES events (id),
  CONSTRAINT fk_event_requirements_requirement FOREIGN KEY (requirement_id) REFERENCES requirements (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Weitere Hinweise zu den Voraussetzungen (freier Text, bereinigtes HTML)
CREATE TABLE IF NOT EXISTS event_requirement_notes (
  event_id    CHAR(36)    NOT NULL PRIMARY KEY,
  note        MEDIUMTEXT  NOT NULL,
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_event_requirement_notes_event FOREIGN KEY (event_id) REFERENCES events (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Nachweis je teilnehmender Person und Voraussetzung. Bezeichnung als Text, damit spätere Änderungen nichts verschieben.
CREATE TABLE IF NOT EXISTS booking_participant_requirements (
  id                   CHAR(36)     NOT NULL PRIMARY KEY,
  booking_id           CHAR(36)     NOT NULL,
  participant_id       CHAR(36)     NOT NULL,
  requirement_id       CHAR(36)     NOT NULL,
  label                VARCHAR(200) NOT NULL,
  timing               VARCHAR(20)  NOT NULL,
  due_date             DATE         NULL,
  confirmed            TINYINT(1)   NOT NULL DEFAULT 0,
  value                VARCHAR(255) NULL,
  file_id              CHAR(36)     NULL,
  status               VARCHAR(20)  NOT NULL DEFAULT 'open' COMMENT 'open | submitted | approved | rejected',
  review_note          VARCHAR(500) NULL,
  submitted_at         DATETIME(3)  NULL,
  reviewed_at          DATETIME(3)  NULL,
  reviewed_by_user_id  CHAR(36)     NULL,
  updated_at           DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_bpr_participant_requirement (participant_id, requirement_id),
  KEY ix_bpr_booking (booking_id),
  KEY ix_bpr_status (status, due_date),
  CONSTRAINT fk_bpr_booking     FOREIGN KEY (booking_id)          REFERENCES bookings (id)             ON DELETE CASCADE,
  CONSTRAINT fk_bpr_participant FOREIGN KEY (participant_id)      REFERENCES booking_participants (id) ON DELETE CASCADE,
  CONSTRAINT fk_bpr_requirement FOREIGN KEY (requirement_id)      REFERENCES requirements (id),
  CONSTRAINT fk_bpr_file        FOREIGN KEY (file_id)             REFERENCES files (id),
  CONSTRAINT fk_bpr_reviewed_by FOREIGN KEY (reviewed_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
