-- Test- oder Produktivbetrieb je Zahlungsanbieter (umschaltbar in der Verwaltung; die Schlüssel stehen in .env).
-- Jede Zahlung merkt sich ihren Modus, damit Abfrage und Erstattung auch nach dem Umschalten die richtigen Schlüssel nehmen.

CREATE TABLE payment_provider_settings (
  provider            VARCHAR(40)   NOT NULL,
  mode                VARCHAR(4)    NOT NULL DEFAULT 'test' COMMENT 'test | live',
  updated_by_user_id  CHAR(36)      NULL,
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (provider)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE payments ADD COLUMN mode VARCHAR(4) NOT NULL DEFAULT 'test' COMMENT 'test | live, beim Start der Zahlung' AFTER provider;
