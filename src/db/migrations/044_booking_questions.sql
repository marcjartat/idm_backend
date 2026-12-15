-- Modul booking-questions („Buchungsfragen“): Zusatzfragen beim Buchen, je Buchung oder je Person.
-- Katalog für die ganze Instanz; an der Veranstaltung ausgewählt (Termine übernehmen die Auswahl), je mit Pflicht.
-- Antworten werden mit Schlüssel, Bezeichnung und Anzeigetext zum Zeitpunkt der Buchung gespeichert.

CREATE TABLE booking_questions (
  id                  CHAR(36)      NOT NULL PRIMARY KEY,
  question_key        VARCHAR(50)   NOT NULL COMMENT 'Schlüssel in der API (fields.<schlüssel>)',
  label               VARCHAR(200)  NOT NULL,
  help                VARCHAR(500)  NULL,
  field_type          VARCHAR(20)   NOT NULL COMMENT 'text | textarea | number | boolean | select | multiselect',
  scope               VARCHAR(20)   NOT NULL COMMENT 'booking (einmal je Buchung) | participant (je Person)',
  options             TEXT          NULL     COMMENT 'Auswahlwerte als JSON [{key, label}]',
  is_active           TINYINT(1)    NOT NULL DEFAULT 1,
  sort_order          INT           NOT NULL DEFAULT 0,
  updated_by_user_id  CHAR(36)      NULL,
  created_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_booking_questions_key (question_key),
  CONSTRAINT fk_booking_questions_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE booking_question_translations (
  question_id        CHAR(36)      NOT NULL,
  lang               VARCHAR(10)   NOT NULL,
  label              VARCHAR(200)  NULL,
  help               VARCHAR(500)  NULL,
  options            TEXT          NULL COMMENT 'JSON { key: Bezeichnung }',
  updated_by_user_id CHAR(36)      NULL,
  updated_at         DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (question_id, lang),
  CONSTRAINT fk_booking_question_translations_question FOREIGN KEY (question_id) REFERENCES booking_questions (id) ON DELETE CASCADE,
  CONSTRAINT fk_booking_question_translations_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE event_booking_questions (
  event_id     CHAR(36)    NOT NULL,
  question_id  CHAR(36)    NOT NULL,
  is_required  TINYINT(1)  NOT NULL DEFAULT 0,
  PRIMARY KEY (event_id, question_id),
  CONSTRAINT fk_event_booking_questions_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE,
  CONSTRAINT fk_event_booking_questions_question FOREIGN KEY (question_id) REFERENCES booking_questions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE booking_answers (
  id              CHAR(36)      NOT NULL PRIMARY KEY,
  booking_id      CHAR(36)      NOT NULL,
  participant_id  CHAR(36)      NULL     COMMENT 'NULL = Frage an die ganze Buchung',
  question_id     CHAR(36)      NULL     COMMENT 'NULL, wenn die Frage später gelöscht wurde',
  question_key    VARCHAR(50)   NOT NULL,
  label           VARCHAR(200)  NOT NULL COMMENT 'Bezeichnung (Deutsch) zum Zeitpunkt der Buchung',
  field_type      VARCHAR(20)   NOT NULL,
  value           TEXT          NULL     COMMENT 'Antwort als JSON (Text, Zahl, true/false, Schlüssel oder Liste von Schlüsseln)',
  display         TEXT          NULL     COMMENT 'Antwort als Text (Deutsch) zum Zeitpunkt der Buchung',
  sort_order      INT           NOT NULL DEFAULT 0,
  created_at      DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_booking_answers_booking (booking_id),
  CONSTRAINT fk_booking_answers_booking FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE CASCADE,
  CONSTRAINT fk_booking_answers_participant FOREIGN KEY (participant_id) REFERENCES booking_participants (id) ON DELETE CASCADE,
  CONSTRAINT fk_booking_answers_question FOREIGN KEY (question_id) REFERENCES booking_questions (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
