-- Online-Zahlung nur bis zu einem Betrag (Modul payments). Eine Zeile.
CREATE TABLE IF NOT EXISTS payment_settings (
  id                 TINYINT      NOT NULL PRIMARY KEY,
  online_max_cents   INT UNSIGNED NULL COMMENT 'NULL = ohne Grenze',
  over_limit         VARCHAR(20)  NOT NULL DEFAULT 'invoice' COMMENT 'invoice: auf Rechnung buchen | request: nur als Anfrage',
  updated_by_user_id CHAR(36)     NULL,
  updated_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_payment_settings_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
