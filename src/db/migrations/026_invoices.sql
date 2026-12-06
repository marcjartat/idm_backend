-- Modul invoices: Rechnungen und Storno-Rechnungen zu Buchungen.
-- Eine Rechnung ist nach dem Ausstellen unveränderlich: Empfänger, Absender und Positionen stehen als
-- Abschrift in der Rechnung, das PDF liegt als private Datei in files. Korrigiert wird nur über eine
-- Storno-Rechnung (negative Beträge, verweist auf das Original) und gegebenenfalls eine neue Rechnung.
CREATE TABLE IF NOT EXISTS invoices (
  id                    CHAR(36)     NOT NULL PRIMARY KEY,
  number                VARCHAR(40)  NOT NULL,
  kind                  VARCHAR(20)  NOT NULL COMMENT 'invoice | cancellation (Storno-Rechnung)',
  purpose               VARCHAR(20)  NOT NULL DEFAULT 'booking' COMMENT 'booking | fee (Stornogebühr)',
  booking_id            CHAR(36)     NOT NULL,
  cancels_invoice_id    CHAR(36)     NULL COMMENT 'Storno-Rechnung: die stornierte Rechnung',
  cancelled_by_id       CHAR(36)     NULL COMMENT 'Rechnung: ihre Storno-Rechnung',
  invoice_date          DATE         NOT NULL,
  service_from          DATE         NULL COMMENT 'Leistungszeitraum (Termin)',
  service_to            DATE         NULL,
  due_date              DATE         NULL,
  currency              CHAR(3)      NOT NULL,
  net_cents             INT          NOT NULL,
  tax_cents             INT          NOT NULL,
  gross_cents           INT          NOT NULL,
  -- Abschrift Empfänger
  recipient_company     VARCHAR(200) NULL,
  recipient_name        VARCHAR(201) NOT NULL,
  recipient_street      VARCHAR(200) NULL,
  recipient_postal_code VARCHAR(20)  NULL,
  recipient_city        VARCHAR(100) NULL,
  recipient_country     CHAR(2)      NULL,
  recipient_vat_id      VARCHAR(30)  NULL,
  recipient_email       VARCHAR(320) NULL,
  -- Abschrift Absender und Zahlung
  seller_name           VARCHAR(100) NOT NULL,
  seller_address        TEXT         NULL,
  seller_vat_id         VARCHAR(30)  NULL,
  bank_name             VARCHAR(100) NULL,
  iban                  VARCHAR(40)  NULL,
  bic                   VARCHAR(15)  NULL,
  -- Bezug
  booking_number        VARCHAR(40)  NOT NULL,
  event_title           VARCHAR(255) NOT NULL,
  pdf_file_id           CHAR(36)     NULL,
  mailed_at             DATETIME(3)  NULL COMMENT 'Mail an die buchende Person eingereiht',
  created_by_user_id    CHAR(36)     NULL,
  created_at            DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_invoices_number (number),
  KEY ix_invoices_booking (booking_id, created_at),
  KEY ix_invoices_date (invoice_date),
  CONSTRAINT fk_invoices_booking FOREIGN KEY (booking_id) REFERENCES bookings (id),
  CONSTRAINT fk_invoices_cancels FOREIGN KEY (cancels_invoice_id) REFERENCES invoices (id),
  CONSTRAINT fk_invoices_cancelled_by FOREIGN KEY (cancelled_by_id) REFERENCES invoices (id),
  CONSTRAINT fk_invoices_pdf FOREIGN KEY (pdf_file_id) REFERENCES files (id),
  CONSTRAINT fk_invoices_created_by FOREIGN KEY (created_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Positionen; Beträge brutto (Storno negativ). USt. je Satz wird aus den Positionen berechnet.
CREATE TABLE IF NOT EXISTS invoice_items (
  id                CHAR(36)      NOT NULL PRIMARY KEY,
  invoice_id        CHAR(36)      NOT NULL,
  position          INT UNSIGNED  NOT NULL,
  label             VARCHAR(500)  NOT NULL,
  quantity          DECIMAL(10,2) NOT NULL DEFAULT 1,
  unit_gross_cents  INT           NULL,
  gross_cents       INT           NOT NULL,
  tax_rate          DECIMAL(5,2)  NOT NULL DEFAULT 0,
  KEY ix_invoice_items (invoice_id, position),
  CONSTRAINT fk_invoice_items_invoice FOREIGN KEY (invoice_id) REFERENCES invoices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Einstellungen (eine Zeile). Absendername, Anschrift, Logo und Fußzeile kommen aus message_settings.
CREATE TABLE IF NOT EXISTS invoice_settings (
  id                  TINYINT UNSIGNED NOT NULL PRIMARY KEY,
  vat_id              VARCHAR(30)  NULL COMMENT 'UID-Nummer des Absenders',
  bank_name           VARCHAR(100) NULL,
  iban                VARCHAR(40)  NULL,
  bic                 VARCHAR(15)  NULL,
  due_days            INT UNSIGNED NOT NULL DEFAULT 14 COMMENT 'Zahlungsziel in Tagen, 0 = sofort',
  note                TEXT         NULL COMMENT 'Zusatztext unter den Beträgen',
  updated_by_user_id  CHAR(36)     NULL,
  updated_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_invoice_settings_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO invoice_settings (id, due_days) VALUES (1, 14);
