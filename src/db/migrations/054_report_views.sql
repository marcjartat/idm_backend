-- Modul reports („Berichte“): gespeicherte Ansichten (Bericht mit Filtern), für alle mit Zugriff auf Berichte sichtbar.

CREATE TABLE report_views (
  id                  CHAR(36)       NOT NULL PRIMARY KEY,
  report_key          VARCHAR(50)    NOT NULL,
  name                VARCHAR(100)   NOT NULL,
  query               VARCHAR(2000)  NOT NULL COMMENT 'Filter als Adresse (from=…&event=…)',
  created_by_user_id  CHAR(36)       NULL,
  created_at          DATETIME(3)    NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_report_views_report (report_key),
  CONSTRAINT fk_report_views_user FOREIGN KEY (created_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
