-- Modul vouchers: Wertgutscheine (Guthaben, wird wie eine Zahlung angerechnet, Restguthaben bleibt auf dem Code)
-- und Rabattcodes (Prozent oder Betrag, als Rabattzeile in der Buchung, mit Bedingungen). Ein Code je Buchung.

CREATE TABLE IF NOT EXISTS vouchers (
  id                  CHAR(36)          NOT NULL PRIMARY KEY,
  kind                VARCHAR(20)       NOT NULL COMMENT 'value (Wertgutschein) | discount (Rabattcode)',
  code                VARCHAR(40)       NOT NULL COMMENT 'wie angezeigt, z. B. ABCD-2345',
  code_key            VARCHAR(40)       NOT NULL COMMENT 'zum Vergleich: Großbuchstaben und Ziffern',
  batch               VARCHAR(100)      NULL COMMENT 'Serie, z. B. bei mehreren auf einmal angelegten Codes',
  note                TEXT              NULL COMMENT 'interne Notiz',
  -- Wertgutschein
  initial_cents       INT               NULL,
  balance_cents       INT               NULL COMMENT 'Restguthaben (Summe der Buchungen in voucher_transactions)',
  -- Rabattcode: Prozent oder Betrag
  discount_percent    DECIMAL(5,2)      NULL,
  discount_cents      INT               NULL,
  -- Bedingungen
  valid_from          DATE              NULL,
  valid_until         DATE              NULL COMMENT 'einschließlich; NULL = unbegrenzt',
  max_uses            INT UNSIGNED      NULL COMMENT 'Rabattcode: Buchungen insgesamt',
  max_uses_per_email  INT UNSIGNED      NULL COMMENT 'Rabattcode: Buchungen je E-Mail-Adresse',
  min_total_cents     INT               NULL COMMENT 'Rabattcode: Mindestbetrag der Buchung',
  -- Beschenkte Person (Gutschein-PDF und Mail)
  recipient_name      VARCHAR(200)      NULL,
  recipient_email     VARCHAR(320)      NULL,
  dedication          TEXT              NULL COMMENT 'Widmung auf dem PDF',
  lang                VARCHAR(5)        NOT NULL DEFAULT 'de' COMMENT 'Sprache von PDF und Mail',
  blocked_at          DATETIME(3)       NULL COMMENT 'gesperrt: lässt sich nicht mehr einlösen',
  sent_at             DATETIME(3)       NULL COMMENT 'zuletzt per Mail verschickt',
  created_by_user_id  CHAR(36)          NULL,
  updated_by_user_id  CHAR(36)          NULL,
  created_at          DATETIME(3)       NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)       NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_vouchers_code (code_key),
  KEY ix_vouchers_kind (kind, created_at),
  KEY ix_vouchers_batch (batch),
  CONSTRAINT fk_vouchers_created_by FOREIGN KEY (created_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_vouchers_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Rabattcode nur für bestimmte Veranstaltungen bzw. Kategorien (keine Zeile = für alle)
CREATE TABLE IF NOT EXISTS voucher_scopes (
  voucher_id  CHAR(36)    NOT NULL,
  target      VARCHAR(20) NOT NULL COMMENT 'event | category',
  target_id   CHAR(36)    NOT NULL,
  PRIMARY KEY (voucher_id, target, target_id),
  CONSTRAINT fk_voucher_scopes_voucher FOREIGN KEY (voucher_id) REFERENCES vouchers (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Kontobuch eines Wertgutscheins: jede Änderung des Guthabens mit Grund
CREATE TABLE IF NOT EXISTS voucher_transactions (
  id                 CHAR(36)     NOT NULL PRIMARY KEY,
  voucher_id         CHAR(36)     NOT NULL,
  booking_id         CHAR(36)     NULL,
  type               VARCHAR(20)  NOT NULL COMMENT 'issue | redeem | release (zurück, z. B. Storno) | adjust (Korrektur)',
  amount_cents       INT          NOT NULL COMMENT 'Änderung des Guthabens (+/-)',
  balance_after      INT          NOT NULL,
  note               VARCHAR(500) NULL,
  created_by_user_id CHAR(36)     NULL,
  created_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_voucher_tx_voucher (voucher_id, created_at),
  KEY ix_voucher_tx_booking (booking_id),
  CONSTRAINT fk_voucher_tx_voucher FOREIGN KEY (voucher_id) REFERENCES vouchers (id) ON DELETE CASCADE,
  CONSTRAINT fk_voucher_tx_booking FOREIGN KEY (booking_id) REFERENCES bookings (id),
  CONSTRAINT fk_voucher_tx_user    FOREIGN KEY (created_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS voucher_settings (
  id                  TINYINT UNSIGNED  NOT NULL PRIMARY KEY,
  valid_years         SMALLINT UNSIGNED NULL COMMENT 'Vorgabe für neue Wertgutscheine; NULL = unbegrenzt',
  extend_days         SMALLINT UNSIGNED NULL COMMENT 'Guthaben kommt zurück, Gutschein abgelaufen: so viele Tage wieder gültig',
  redeem_url          VARCHAR(500)      NULL COMMENT 'Wo man einlöst (auf dem PDF)',
  pdf_note            TEXT              NULL COMMENT 'Kleingedrucktes auf dem PDF',
  updated_by_user_id  CHAR(36)          NULL,
  updated_at          DATETIME(3)       NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
INSERT IGNORE INTO voucher_settings (id, extend_days) VALUES (1, 90);

-- Eingelöster Code an der Buchung. voucher_cents: mit dem Wertgutschein bezahlter Teil der Summe
-- (zu zahlen bleibt total_cents - voucher_cents). Rabattcodes stehen als Position (kind discount) in booking_items.
ALTER TABLE bookings
  ADD COLUMN voucher_id    CHAR(36)    NULL AFTER total_cents,
  ADD COLUMN voucher_code  VARCHAR(40) NULL AFTER voucher_id,
  ADD COLUMN voucher_cents INT         NOT NULL DEFAULT 0 AFTER voucher_code,
  ADD KEY ix_bookings_voucher (voucher_id),
  ADD CONSTRAINT fk_bookings_voucher FOREIGN KEY (voucher_id) REFERENCES vouchers (id);

-- Rechnung: mit Wertgutschein bezahlter Teil (Abschrift)
ALTER TABLE invoices
  ADD COLUMN voucher_code  VARCHAR(40) NULL AFTER payment_note,
  ADD COLUMN voucher_cents INT         NOT NULL DEFAULT 0 AFTER voucher_code;
