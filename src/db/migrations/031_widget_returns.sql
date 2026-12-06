-- Rückkehr ins Widget nach der Online-Zahlung (Modul widgets).
-- Beim Verlassen des Widgets zur Zahlung merken wir die Seite, auf der das Widget eingebaut ist.
-- Kommt die Person vom Anbieter zurück, schicken wir sie dorthin, mit einem kurzen Einmal-Code (nur dessen Hash steht hier).
-- Das Einbau-Skript löst den Code ein und öffnet das Widget auf der Buchung (target_path).

CREATE TABLE widget_returns (
  id               CHAR(36)       NOT NULL,
  booking_id       CHAR(36)       NOT NULL,
  return_url       VARCHAR(1000)  NOT NULL COMMENT 'Seite mit dem Widget, geprüft gegen die erlaubten Webseiten',
  code_hash        CHAR(64)       NULL COMMENT 'sha256 des Einmal-Codes, gesetzt bei der Rückkehr vom Anbieter',
  target_path      VARCHAR(500)   NULL COMMENT 'Seite im Widget, z. B. /buchung/<token>?notice=paid',
  code_expires_at  DATETIME(3)    NULL,
  used_at          DATETIME(3)    NULL,
  created_at       DATETIME(3)    NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_widget_returns_booking (booking_id, created_at),
  UNIQUE KEY uq_widget_returns_code (code_hash),
  CONSTRAINT fk_widget_returns_booking FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
