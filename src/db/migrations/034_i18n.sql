-- Mehrsprachigkeit (Kernmodul i18n).
-- languages: Sprachen der Instanz. Deutsch (de) ist die Hauptsprache, immer aktiv und Ersatz für fehlende Übersetzungen.
CREATE TABLE languages (
  code         VARCHAR(10)  NOT NULL PRIMARY KEY COMMENT 'ISO 639-1, z. B. de, en',
  sort_order   INT          NOT NULL DEFAULT 0,
  is_active    TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '0 = ausgeblendet, Übersetzungen bleiben',
  created_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO languages (code, sort_order) VALUES ('de', 0), ('en', 10), ('it', 20), ('es', 30);

-- Oberflächentexte: Vorgaben stehen in src/i18n/<sprache>.json, hier nur Abweichungen aus der Verwaltung.
CREATE TABLE ui_translations (
  lang                VARCHAR(10)   NOT NULL,
  msg_key             VARCHAR(150)  NOT NULL,
  value               TEXT          NOT NULL,
  updated_by_user_id  CHAR(36)      NULL,
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (lang, msg_key),
  CONSTRAINT fk_ui_translations_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Übersetzungen der Veranstaltungen (nicht Deutsch; Deutsch steht in events). NULL = Deutsch anzeigen.
CREATE TABLE event_translations (
  event_id            CHAR(36)      NOT NULL,
  lang                VARCHAR(10)   NOT NULL,
  title               VARCHAR(255)  NULL,
  summary             TEXT          NULL,
  description         MEDIUMTEXT    NULL,
  updated_by_user_id  CHAR(36)      NULL,
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (event_id, lang),
  CONSTRAINT fk_event_translations_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE,
  CONSTRAINT fk_event_translations_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Sprache der Buchung: Mails, PDF und Rechnung gehen in dieser Sprache hinaus
ALTER TABLE bookings
  ADD COLUMN lang VARCHAR(10) NOT NULL DEFAULT 'de' COMMENT 'Sprache, in der gebucht wurde' AFTER source;
