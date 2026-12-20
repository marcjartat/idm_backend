-- Teilnehmerseite je Termin (Modul bookings): Listenvorlagen für den Excel-Export.
-- Spalten kommen aus lib/reports (Grundspalten der Teilnehmenden und Spalten anderer Module, z. B. Buchungsfragen).
CREATE TABLE participant_lists (
  id           CHAR(36)      NOT NULL PRIMARY KEY,
  name         VARCHAR(100)  NOT NULL,
  all_columns  TINYINT(1)    NOT NULL DEFAULT 0 COMMENT '1 = alle verfügbaren Spalten (Gesamtübersicht)',
  column_keys  TEXT          NULL COMMENT 'JSON: Spaltenschlüssel in Reihenfolge',
  row_filters  TEXT          NULL COMMENT 'JSON: [{ column, op: filled|empty|eq|ne|contains, value }], alle müssen passen',
  sort_key     VARCHAR(60)   NULL COMMENT 'Spalte zum Sortieren, leer = Nachname',
  sort_order   INT           NOT NULL DEFAULT 0,
  created_at   DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO participant_lists (id, name, all_columns, column_keys, sort_order) VALUES
  (UUID(), 'Teilnehmerliste', 0, '["last_name","first_name","email","company","number","booker","phone"]', 10),
  (UUID(), 'Anwesenheitsliste', 0, '["last_name","first_name","company","checked_in"]', 20),
  (UUID(), 'Gesamtübersicht', 1, NULL, 90);

-- Modul checkin: Check-in eines Termins abgeschlossen (danach kein Einchecken und Zurücknehmen mehr)
CREATE TABLE checkin_closures (
  occurrence_id      CHAR(36)     NOT NULL PRIMARY KEY,
  closed_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  closed_by_user_id  CHAR(36)     NULL,
  CONSTRAINT fk_checkin_closures_occurrence FOREIGN KEY (occurrence_id) REFERENCES event_occurrences (id) ON DELETE CASCADE,
  CONSTRAINT fk_checkin_closures_user FOREIGN KEY (closed_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
