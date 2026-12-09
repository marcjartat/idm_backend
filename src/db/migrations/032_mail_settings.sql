-- Mailversand aus der Verwaltung (nur Admins). Eine Zeile je Instanz.
-- source: env = Angaben aus der Konfiguration (.env: MAIL_TRANSPORT, MAIL_FROM, SMTP_…), custom = die Angaben hier.
-- smtp_pass_enc: Passwort verschlüsselt (AES-256-GCM) mit SETTINGS_KEY aus der .env; ohne diesen Schlüssel nicht lesbar.
CREATE TABLE mail_settings (
  id                  TINYINT       NOT NULL DEFAULT 1,
  source              ENUM('env', 'custom') NOT NULL DEFAULT 'env',
  transport           ENUM('smtp', 'file') NOT NULL DEFAULT 'smtp',
  from_address        VARCHAR(254)  NULL,
  smtp_host           VARCHAR(255)  NULL,
  smtp_port           SMALLINT UNSIGNED NULL,
  smtp_security       ENUM('starttls', 'tls', 'none') NOT NULL DEFAULT 'starttls',
  smtp_user           VARCHAR(255)  NULL,
  smtp_pass_enc       VARCHAR(1024) NULL,
  updated_by_user_id  CHAR(36)      NULL,
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO mail_settings (id) VALUES (1);
