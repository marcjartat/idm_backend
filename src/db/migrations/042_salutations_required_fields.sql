-- Pflichtangaben und Höchstzahl je Buchung (Buchungsart der Veranstaltung bzw. eines Termins),
-- Anreden (Modul salutations) und Zustimmung zur Datenschutzerklärung.

ALTER TABLE event_booking
  ADD COLUMN salutation_required        TINYINT(1)        NOT NULL DEFAULT 0 AFTER payment_options,
  ADD COLUMN company_required           TINYINT(1)        NOT NULL DEFAULT 0 AFTER salutation_required,
  ADD COLUMN participant_email_required TINYINT(1)        NOT NULL DEFAULT 0 AFTER company_required,
  ADD COLUMN max_per_booking            SMALLINT UNSIGNED NULL COMMENT 'Höchstzahl Personen je Buchung; NULL = ohne eigene Grenze' AFTER participant_email_required;

ALTER TABLE event_occurrence_booking
  ADD COLUMN salutation_required        TINYINT(1)        NOT NULL DEFAULT 0 AFTER payment_options,
  ADD COLUMN company_required           TINYINT(1)        NOT NULL DEFAULT 0 AFTER salutation_required,
  ADD COLUMN participant_email_required TINYINT(1)        NOT NULL DEFAULT 0 AFTER company_required,
  ADD COLUMN max_per_booking            SMALLINT UNSIGNED NULL AFTER participant_email_required;

-- Schlüssel der Anrede (salutations.salutation_key), bleibt erhalten, auch wenn die Anrede später entfällt
ALTER TABLE bookings
  ADD COLUMN salutation          VARCHAR(50)  NULL AFTER kind,
  ADD COLUMN privacy_accepted_at DATETIME(3)  NULL AFTER terms_accepted_at;

ALTER TABLE booking_participants
  ADD COLUMN salutation VARCHAR(50) NULL AFTER booking_id;

CREATE TABLE salutations (
  id                  CHAR(36)      NOT NULL PRIMARY KEY,
  salutation_key      VARCHAR(50)   NOT NULL COMMENT 'gespeichert an Buchung und Person, z. B. frau',
  label               VARCHAR(50)   NOT NULL COMMENT 'Auswahl im Formular, z. B. Frau',
  greeting            VARCHAR(150)  NOT NULL COMMENT 'Briefanrede in Mails, Platzhalter {vorname} {nachname}',
  is_active           TINYINT(1)    NOT NULL DEFAULT 1,
  sort_order          INT           NOT NULL DEFAULT 0,
  updated_by_user_id  CHAR(36)      NULL,
  created_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_salutations_key (salutation_key),
  CONSTRAINT fk_salutations_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE salutation_translations (
  salutation_id      CHAR(36)      NOT NULL,
  lang               VARCHAR(10)   NOT NULL,
  label              VARCHAR(50)   NULL,
  greeting           VARCHAR(150)  NULL,
  updated_by_user_id CHAR(36)      NULL,
  updated_at         DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (salutation_id, lang),
  CONSTRAINT fk_salutation_translations_salutation FOREIGN KEY (salutation_id) REFERENCES salutations (id) ON DELETE CASCADE,
  CONSTRAINT fk_salutation_translations_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO salutations (id, salutation_key, label, greeting, sort_order) VALUES
  ('5a1e0000-0000-4000-8000-000000000001', 'frau',   'Frau',         'Sehr geehrte Frau {nachname}',   10),
  ('5a1e0000-0000-4000-8000-000000000002', 'herr',   'Herr',         'Sehr geehrter Herr {nachname}',  20),
  ('5a1e0000-0000-4000-8000-000000000003', 'divers', 'Divers',       'Guten Tag {vorname} {nachname}', 30),
  ('5a1e0000-0000-4000-8000-000000000004', 'keine',  'Ohne Angabe',  'Guten Tag {vorname} {nachname}', 40);

INSERT INTO salutation_translations (salutation_id, lang, label, greeting) VALUES
  ('5a1e0000-0000-4000-8000-000000000001', 'en', 'Ms',             'Dear Ms {nachname}'),
  ('5a1e0000-0000-4000-8000-000000000002', 'en', 'Mr',             'Dear Mr {nachname}'),
  ('5a1e0000-0000-4000-8000-000000000003', 'en', 'Diverse',        'Dear {vorname} {nachname}'),
  ('5a1e0000-0000-4000-8000-000000000004', 'en', 'Not specified',  'Dear {vorname} {nachname}'),
  ('5a1e0000-0000-4000-8000-000000000001', 'it', 'Signora',        'Gentile Signora {nachname}'),
  ('5a1e0000-0000-4000-8000-000000000002', 'it', 'Signore',        'Gentile Signor {nachname}'),
  ('5a1e0000-0000-4000-8000-000000000003', 'it', 'Altro',          'Buongiorno {vorname} {nachname}'),
  ('5a1e0000-0000-4000-8000-000000000004', 'it', 'Non specificato','Buongiorno {vorname} {nachname}'),
  ('5a1e0000-0000-4000-8000-000000000001', 'es', 'Sra.',           'Estimada Sra. {nachname}'),
  ('5a1e0000-0000-4000-8000-000000000002', 'es', 'Sr.',            'Estimado Sr. {nachname}'),
  ('5a1e0000-0000-4000-8000-000000000003', 'es', 'Otro',           'Buenos días, {vorname} {nachname}'),
  ('5a1e0000-0000-4000-8000-000000000004', 'es', 'Sin especificar','Buenos días, {vorname} {nachname}');
