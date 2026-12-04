-- Ein/Aus-Zustand der optionalen Module. Keine Zeile = Vorgabe des Moduls (defaultEnabled).
-- Kernmodule stehen hier nicht drin, sie sind immer aktiv.
CREATE TABLE modules (
  name               VARCHAR(64) NOT NULL PRIMARY KEY,
  is_enabled         TINYINT(1)  NOT NULL,
  updated_by_user_id CHAR(36)    NULL,
  updated_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_modules_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
