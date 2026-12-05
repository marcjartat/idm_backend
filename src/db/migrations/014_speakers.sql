-- Optionales Modul speakers: Referent:innen, je Termin zugeordnet, je Tag überschreibbar.
-- IF NOT EXISTS: nach einem Abbruch gefahrlos wiederholbar.

CREATE TABLE IF NOT EXISTS speakers (
  id                 CHAR(36)     NOT NULL PRIMARY KEY,
  name               VARCHAR(200) NOT NULL,
  title              VARCHAR(200) NULL COMMENT 'z. B. Funktion oder akademischer Titel, öffentlich',
  organization       VARCHAR(200) NULL COMMENT 'öffentlich',
  bio                TEXT         NULL COMMENT 'Kurzvorstellung, bereinigtes HTML, öffentlich',
  email              VARCHAR(255) NULL COMMENT 'intern',
  phone              VARCHAR(50)  NULL COMMENT 'intern',
  is_active          TINYINT(1)   NOT NULL DEFAULT 1,
  created_by_user_id CHAR(36)     NULL,
  updated_by_user_id CHAR(36)     NULL,
  created_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_speakers_name (name),
  CONSTRAINT fk_speakers_created_by FOREIGN KEY (created_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_speakers_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Referent:innen eines Termins (gelten für alle Tage ohne eigene Angabe)
CREATE TABLE IF NOT EXISTS event_occurrence_speakers (
  occurrence_id CHAR(36) NOT NULL,
  speaker_id    CHAR(36) NOT NULL,
  sort_order    INT      NOT NULL DEFAULT 0,
  PRIMARY KEY (occurrence_id, speaker_id),
  KEY ix_eosp_speaker (speaker_id),
  CONSTRAINT fk_eosp_occurrence FOREIGN KEY (occurrence_id) REFERENCES event_occurrences (id) ON DELETE CASCADE,
  CONSTRAINT fk_eosp_speaker    FOREIGN KEY (speaker_id)    REFERENCES speakers (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Abweichende Referent:innen eines Tags. Keine Zeile = die des Termins gelten.
CREATE TABLE IF NOT EXISTS event_occurrence_session_speakers (
  session_id CHAR(36) NOT NULL,
  speaker_id CHAR(36) NOT NULL,
  sort_order INT      NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, speaker_id),
  KEY ix_eossp_speaker (speaker_id),
  CONSTRAINT fk_eossp_session FOREIGN KEY (session_id) REFERENCES event_occurrence_sessions (id) ON DELETE CASCADE,
  CONSTRAINT fk_eossp_speaker FOREIGN KEY (speaker_id) REFERENCES speakers (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
