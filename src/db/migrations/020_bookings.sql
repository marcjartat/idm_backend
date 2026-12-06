-- Modul bookings: Buchungsart je Veranstaltung bzw. Termin und die Buchungen selbst.
-- IF NOT EXISTS: nach einem Abbruch gefahrlos wiederholbar.

-- Buchungsart einer Veranstaltung. Keine Zeile = keine Buchung (nur Information).
CREATE TABLE IF NOT EXISTS event_booking (
  event_id        CHAR(36)      NOT NULL PRIMARY KEY,
  mode            VARCHAR(20)   NOT NULL COMMENT 'direct | request | external | none',
  external_url    VARCHAR(1000) NULL COMMENT 'nur extern; Platzhalter {occurrence_id}, {event_slug}, {date}',
  external_label  VARCHAR(100)  NULL COMMENT 'Beschriftung des Knopfs',
  price_fixed_at  VARCHAR(20)   NOT NULL DEFAULT 'request' COMMENT 'nur Anfrage: request | confirmation',
  updated_at      DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_event_booking_event FOREIGN KEY (event_id) REFERENCES events (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Eigene Buchungsart eines Termins. Keine Zeile = die der Veranstaltung gilt.
CREATE TABLE IF NOT EXISTS event_occurrence_booking (
  occurrence_id   CHAR(36)      NOT NULL PRIMARY KEY,
  mode            VARCHAR(20)   NOT NULL,
  external_url    VARCHAR(1000) NULL,
  external_label  VARCHAR(100)  NULL,
  price_fixed_at  VARCHAR(20)   NOT NULL DEFAULT 'request',
  updated_at      DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_event_occurrence_booking_occurrence FOREIGN KEY (occurrence_id) REFERENCES event_occurrences (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Fortlaufende Nummern (Buchungen, später Rechnungen), je Name und Zeitraum (z. B. Jahr)
CREATE TABLE IF NOT EXISTS number_sequences (
  name    VARCHAR(40)  NOT NULL,
  period  VARCHAR(10)  NOT NULL,
  value   INT UNSIGNED NOT NULL,
  PRIMARY KEY (name, period)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Buchungen und Anfragen. Personendaten stehen vorerst in der Buchung selbst (später Verweis auf Personen/CRM).
CREATE TABLE IF NOT EXISTS bookings (
  id                  CHAR(36)      NOT NULL PRIMARY KEY,
  number              VARCHAR(30)   NOT NULL,
  access_token        CHAR(43)      NOT NULL COMMENT 'geheimer Link für die Buchenden',
  occurrence_id       CHAR(36)      NOT NULL,
  kind                VARCHAR(20)   NOT NULL COMMENT 'booking | request',
  status              VARCHAR(20)   NOT NULL COMMENT 'requested | waitlisted | pending | confirmed | declined | cancelled',
  price_fixed_at      VARCHAR(20)   NOT NULL COMMENT 'booking | request | confirmation',
  first_name          VARCHAR(100)  NOT NULL,
  last_name           VARCHAR(100)  NOT NULL,
  email               VARCHAR(320)  NOT NULL,
  phone               VARCHAR(50)   NULL,
  company             VARCHAR(200)  NULL,
  street              VARCHAR(200)  NULL,
  postal_code         VARCHAR(20)   NULL,
  city                VARCHAR(100)  NULL,
  country             CHAR(2)       NULL COMMENT 'ISO 3166-1, z. B. AT',
  vat_id              VARCHAR(30)   NULL COMMENT 'UID-Nummer',
  message             TEXT          NULL COMMENT 'Nachricht der Buchenden',
  internal_note       TEXT          NULL,
  user_id             CHAR(36)      NULL COMMENT 'angemeldete Person, sonst Gast',
  currency            CHAR(3)       NOT NULL,
  total_cents         INT           NULL COMMENT 'NULL = Preis offen (auf Anfrage)',
  payment_method      VARCHAR(40)   NOT NULL DEFAULT 'invoice',
  payment_status      VARCHAR(20)   NOT NULL DEFAULT 'none' COMMENT 'none | open | paid | refunded',
  paid_at             DATETIME(3)   NULL,
  terms_accepted_at   DATETIME(3)   NULL,
  source              VARCHAR(20)   NOT NULL DEFAULT 'public' COMMENT 'public | api | admin',
  confirmed_at        DATETIME(3)   NULL,
  cancelled_at        DATETIME(3)   NULL,
  updated_by_user_id  CHAR(36)      NULL,
  created_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_bookings_number (number),
  UNIQUE KEY uq_bookings_token (access_token),
  KEY ix_bookings_occurrence (occurrence_id, status),
  KEY ix_bookings_created (created_at),
  KEY ix_bookings_email (email),
  CONSTRAINT fk_bookings_occurrence FOREIGN KEY (occurrence_id) REFERENCES event_occurrences (id),
  CONSTRAINT fk_bookings_user       FOREIGN KEY (user_id)       REFERENCES users (id),
  CONSTRAINT fk_bookings_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS booking_participants (
  id          CHAR(36)     NOT NULL PRIMARY KEY,
  booking_id  CHAR(36)     NOT NULL,
  first_name  VARCHAR(100) NOT NULL,
  last_name   VARCHAR(100) NOT NULL,
  email       VARCHAR(320) NULL,
  is_booker   TINYINT(1)   NOT NULL DEFAULT 0 COMMENT 'die buchende Person nimmt selbst teil',
  sort_order  INT          NOT NULL DEFAULT 0,
  KEY ix_booking_participants_booking (booking_id, sort_order),
  CONSTRAINT fk_booking_participants_booking FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Positionen mit eingefrorenem Preis. Preisgruppe und Ort als Text, damit spätere Änderungen nichts verschieben.
CREATE TABLE IF NOT EXISTS booking_items (
  id                 CHAR(36)      NOT NULL PRIMARY KEY,
  booking_id         CHAR(36)      NOT NULL,
  participant_id     CHAR(36)      NULL COMMENT 'NULL = gilt für die ganze Buchung (pauschal)',
  kind               VARCHAR(20)   NOT NULL DEFAULT 'participation',
  label              VARCHAR(255)  NOT NULL,
  price_option       VARCHAR(80)   NULL COMMENT 'gewählter Preis: Gruppe|Ort, für eine spätere Neuberechnung',
  price_group_key    VARCHAR(64)   NULL,
  price_group_label  VARCHAR(100)  NULL,
  location_id        CHAR(36)      NULL,
  location_name      VARCHAR(200)  NULL,
  unit               VARCHAR(10)   NULL,
  quantity           DECIMAL(10,2) NOT NULL DEFAULT 1,
  unit_amount_cents  INT           NULL COMMENT 'brutto; NULL = Preis offen',
  total_cents        INT           NULL,
  tax_rate           DECIMAL(5,2)  NULL,
  sort_order         INT           NOT NULL DEFAULT 0,
  KEY ix_booking_items_booking (booking_id, sort_order),
  CONSTRAINT fk_booking_items_booking     FOREIGN KEY (booking_id)     REFERENCES bookings (id) ON DELETE CASCADE,
  CONSTRAINT fk_booking_items_participant FOREIGN KEY (participant_id) REFERENCES booking_participants (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
