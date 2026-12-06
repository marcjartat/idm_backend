-- Online-Zahlung (Modul payments und je Anbieter ein Modul).

-- Zahlungsarten je Veranstaltung bzw. Termin: invoice = nur Rechnung, online = nur online, both = zur Wahl
ALTER TABLE event_booking            ADD COLUMN payment_options VARCHAR(20) NOT NULL DEFAULT 'invoice' COMMENT 'invoice | online | both' AFTER participant_mode;
ALTER TABLE event_occurrence_booking ADD COLUMN payment_options VARCHAR(20) NOT NULL DEFAULT 'invoice' COMMENT 'invoice | online | both' AFTER participant_mode;

-- Buchung, die auf die Zahlung wartet (Status pending): Plätze sind bis hold_until gehalten.
-- Danach Status expired (verfallen); über den Link der Buchung lässt sie sich wieder aufnehmen, solange Plätze frei sind.
ALTER TABLE bookings
  ADD COLUMN hold_until       DATETIME(3) NULL COMMENT 'Plätze gehalten bis (Status pending)' AFTER payment_status,
  ADD COLUMN payment_provider VARCHAR(40) NULL COMMENT 'Anbieter bei Online-Zahlung, z. B. stripe' AFTER payment_method,
  ADD KEY ix_bookings_hold (status, hold_until);

-- Zahlungsvorgänge beim Anbieter. Ein Versuch je Zeile; nach einem Abbruch entsteht ein neuer.
CREATE TABLE IF NOT EXISTS payments (
  id                  CHAR(36)      NOT NULL PRIMARY KEY,
  booking_id          CHAR(36)      NOT NULL,
  provider            VARCHAR(40)   NOT NULL,
  status              VARCHAR(20)   NOT NULL DEFAULT 'created' COMMENT 'created | pending | paid | failed | cancelled | expired',
  amount_cents        INT           NOT NULL,
  currency            CHAR(3)       NOT NULL,
  refunded_cents      INT           NOT NULL DEFAULT 0,
  provider_ref        VARCHAR(255)  NULL COMMENT 'Kennung beim Anbieter (Checkout, Bestellung, Zahlung)',
  provider_payment_id VARCHAR(255)  NULL COMMENT 'Kennung der eigentlichen Zahlung, z. B. für Erstattungen',
  provider_status     VARCHAR(60)   NULL COMMENT 'Status, wie ihn der Anbieter meldet',
  checkout_url        VARCHAR(2000) NULL,
  last_error          VARCHAR(1000) NULL,
  paid_at             DATETIME(3)   NULL,
  created_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_payments_booking (booking_id, created_at),
  KEY ix_payments_ref (provider, provider_ref),
  KEY ix_payments_created (created_at),
  CONSTRAINT fk_payments_booking FOREIGN KEY (booking_id) REFERENCES bookings (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Erstattungen über den Anbieter; ausgeführt im Hintergrund über die Warteschlange (Kanal payment_refund)
CREATE TABLE IF NOT EXISTS payment_refunds (
  id                  CHAR(36)      NOT NULL PRIMARY KEY,
  payment_id          CHAR(36)      NOT NULL,
  amount_cents        INT           NOT NULL,
  status              VARCHAR(20)   NOT NULL DEFAULT 'pending' COMMENT 'pending | done | failed',
  provider_ref        VARCHAR(255)  NULL,
  last_error          VARCHAR(1000) NULL,
  created_by_user_id  CHAR(36)      NULL,
  created_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_payment_refunds_payment (payment_id),
  CONSTRAINT fk_payment_refunds_payment FOREIGN KEY (payment_id) REFERENCES payments (id),
  CONSTRAINT fk_payment_refunds_user FOREIGN KEY (created_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Rechnung: Hinweis, dass schon bezahlt wurde (statt der Bitte um Überweisung)
ALTER TABLE invoices ADD COLUMN payment_note VARCHAR(255) NULL COMMENT 'z. B. Bezahlt am … per Online-Zahlung' AFTER bic;
