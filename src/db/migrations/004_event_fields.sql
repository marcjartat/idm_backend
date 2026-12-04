-- Modul Inhaltsfelder: zusätzliche Felder für Veranstaltungen, einmal pro Instanz festgelegt.
-- field_key und type stehen nach dem Anlegen fest (field_key ist der Schlüssel in der API).
CREATE TABLE event_field_definitions (
  id                  CHAR(36)     NOT NULL PRIMARY KEY,
  field_key           VARCHAR(64)  NOT NULL,
  label               VARCHAR(255) NOT NULL,
  help_text           VARCHAR(500) NULL,
  type                ENUM('richtext','text','number','boolean','select') NOT NULL,
  options             JSON         NULL COMMENT 'nur bei select: Liste der Auswahlwerte',
  is_required         TINYINT(1)   NOT NULL DEFAULT 0 COMMENT 'Pflicht vor dem Veröffentlichen',
  is_public           TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '0 = nur intern, nicht in Ausgabe und API',
  occurrence_override TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '1 = Termine dürfen einen eigenen Wert haben; sonst gilt immer der Wert der Veranstaltung',
  is_active           TINYINT(1)   NOT NULL DEFAULT 1 COMMENT 'deaktivieren statt löschen, Werte bleiben erhalten',
  sort_order          INT          NOT NULL DEFAULT 0,
  created_by_user_id  CHAR(36)     NULL,
  updated_by_user_id  CHAR(36)     NULL,
  created_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_event_field_key (field_key),
  CONSTRAINT fk_event_field_created_by FOREIGN KEY (created_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_event_field_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Werte je Veranstaltung. Leere Werte werden nicht gespeichert (keine Zeile = kein Wert).
-- Termine erhalten später eine eigene Tabelle mit Überschreibungen (live geerbt, NULL = Wert der Veranstaltung).
CREATE TABLE event_field_values (
  event_id   CHAR(36)    NOT NULL,
  field_id   CHAR(36)    NOT NULL,
  value      MEDIUMTEXT  NOT NULL COMMENT 'richtext: bereinigtes HTML; number: Dezimalzahl mit Punkt; boolean: 1/0',
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (event_id, field_id),
  KEY ix_event_field_values_field (field_id),
  CONSTRAINT fk_event_field_values_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE,
  CONSTRAINT fk_event_field_values_field FOREIGN KEY (field_id) REFERENCES event_field_definitions (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Beispielfelder
INSERT INTO event_field_definitions (id, field_key, label, help_text, type, is_required, is_public, occurrence_override, sort_order)
VALUES
  ('5f0c1a2e-0001-4000-8000-000000000001', 'target_group', 'Zielgruppe', 'Für wen ist die Veranstaltung gedacht?', 'richtext', 0, 1, 0, 10),
  ('5f0c1a2e-0001-4000-8000-000000000002', 'prerequisites', 'Voraussetzungen', 'Was Teilnehmende mitbringen oder vorher absolviert haben müssen.', 'richtext', 0, 1, 0, 20),
  ('5f0c1a2e-0001-4000-8000-000000000003', 'access_notes', 'Zugang', 'z. B. Sicherheitsschuhe, Anmeldung am Empfang. Kann je Termin (Ort) abweichen.', 'richtext', 0, 1, 1, 30);
