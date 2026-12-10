-- Modul bookings: Katalog externer Buchungssysteme (z. B. Partnerportal, Ticketshop).
-- Die Buchungsart „Externes Buchungssystem“ verweist auf einen Eintrag statt eine eigene Adresse zu speichern.
-- Ohne Adresse gibt es keinen Knopf, nur Beschriftung (als Pill) und Hinweistext.

CREATE TABLE booking_systems (
  id                  CHAR(36)      NOT NULL PRIMARY KEY,
  name                VARCHAR(100)  NOT NULL COMMENT 'intern, z. B. Partnerportal',
  url                 VARCHAR(1000) NULL COMMENT 'Platzhalter {occurrence_id}, {event_slug}, {date}; leer = kein Knopf',
  label               VARCHAR(100)  NULL COMMENT 'Text für Knopf bzw. Pill, z. B. Nur über Partnerportal',
  note                VARCHAR(1000) NULL COMMENT 'Hinweistext für Buchende',
  is_active           TINYINT(1)    NOT NULL DEFAULT 1,
  sort_order          INT           NOT NULL DEFAULT 0,
  updated_by_user_id  CHAR(36)      NULL,
  created_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_booking_systems_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE booking_system_translations (
  booking_system_id  CHAR(36)      NOT NULL,
  lang               VARCHAR(10)   NOT NULL,
  label              VARCHAR(100)  NULL,
  note               VARCHAR(1000) NULL,
  updated_by_user_id CHAR(36)      NULL,
  updated_at         DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (booking_system_id, lang),
  CONSTRAINT fk_booking_system_translations_system FOREIGN KEY (booking_system_id) REFERENCES booking_systems (id) ON DELETE CASCADE,
  CONSTRAINT fk_booking_system_translations_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE event_booking
  ADD COLUMN external_system_id CHAR(36) NULL COMMENT 'nur extern: Eintrag aus booking_systems' AFTER mode,
  ADD CONSTRAINT fk_event_booking_system FOREIGN KEY (external_system_id) REFERENCES booking_systems (id);

ALTER TABLE event_occurrence_booking
  ADD COLUMN external_system_id CHAR(36) NULL AFTER mode,
  ADD CONSTRAINT fk_event_occurrence_booking_system FOREIGN KEY (external_system_id) REFERENCES booking_systems (id);

-- Bisherige Links je Veranstaltung bzw. Termin werden zu Katalog-Einträgen (gleiche Adresse und Beschriftung = ein Eintrag)
INSERT INTO booking_systems (id, name, url, label)
SELECT UUID(), LEFT(COALESCE(x.external_label, x.external_url), 100), x.external_url, x.external_label
  FROM (SELECT external_url, external_label FROM event_booking WHERE mode = 'external'
        UNION SELECT external_url, external_label FROM event_occurrence_booking WHERE mode = 'external') x;

UPDATE event_booking b JOIN booking_systems s ON s.url <=> b.external_url AND s.label <=> b.external_label
   SET b.external_system_id = s.id WHERE b.mode = 'external';
UPDATE event_occurrence_booking b JOIN booking_systems s ON s.url <=> b.external_url AND s.label <=> b.external_label
   SET b.external_system_id = s.id WHERE b.mode = 'external';

ALTER TABLE event_booking DROP COLUMN external_url, DROP COLUMN external_label;
ALTER TABLE event_occurrence_booking DROP COLUMN external_url, DROP COLUMN external_label;
