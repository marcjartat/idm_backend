-- Warteschlange für alles, was nach außen geht (vorerst E-Mails, später Webhooks und Anbindungen).
-- Erst speichern, dann im Hintergrund zustellen: ein Fehler beim Versand bricht keine Buchung ab
-- und wird mit Abstand neu versucht.
CREATE TABLE IF NOT EXISTS outbox (
  id                  CHAR(36)     NOT NULL PRIMARY KEY,
  channel             VARCHAR(20)  NOT NULL COMMENT 'email (später webhook, …)',
  label               VARCHAR(60)  NULL COMMENT 'Anlass, z. B. Schlüssel der Vorlage',
  status              VARCHAR(20)  NOT NULL DEFAULT 'pending' COMMENT 'pending | sending | sent | failed',
  payload             JSON         NOT NULL COMMENT 'email: { to, subject, html, text, attachments }',
  ref_type            VARCHAR(40)  NULL COMMENT 'worauf sich der Eintrag bezieht, z. B. booking',
  ref_id              CHAR(36)     NULL,
  attempts            INT UNSIGNED NOT NULL DEFAULT 0,
  next_attempt_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_error          VARCHAR(1000) NULL,
  sent_at             DATETIME(3)  NULL,
  created_by_user_id  CHAR(36)     NULL,
  created_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_outbox_due (status, next_attempt_at),
  KEY ix_outbox_ref (ref_type, ref_id, created_at),
  KEY ix_outbox_created (created_at),
  CONSTRAINT fk_outbox_created_by FOREIGN KEY (created_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Modul messages: geänderte Vorlagen. Keine Zeile = der mitgelieferte Standardtext gilt.
CREATE TABLE IF NOT EXISTS message_templates (
  template_key        VARCHAR(40)  NOT NULL PRIMARY KEY,
  subject             VARCHAR(255) NOT NULL,
  body                MEDIUMTEXT   NOT NULL COMMENT 'HTML aus dem Editor, mit Platzhaltern {{name}}',
  attach_pdf          TINYINT(1)   NOT NULL DEFAULT 0,
  is_active           TINYINT(1)   NOT NULL DEFAULT 1,
  updated_by_user_id  CHAR(36)     NULL,
  updated_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_message_templates_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Absender und Layout für E-Mails und PDF (eine Zeile)
CREATE TABLE IF NOT EXISTS message_settings (
  id                  TINYINT UNSIGNED NOT NULL PRIMARY KEY DEFAULT 1,
  sender_name         VARCHAR(100) NULL COMMENT 'Name im Absender und Kopf',
  reply_to            VARCHAR(320) NULL COMMENT 'Antworten gehen hierhin',
  staff_email         VARCHAR(320) NULL COMMENT 'Hinweise auf neue Buchungen',
  reminder_days       INT UNSIGNED NULL COMMENT 'Erinnerung an fehlende Nachweise n Tage vor der Frist; NULL = keine',
  address             VARCHAR(1000) NULL COMMENT 'Absenderzeilen im PDF',
  footer              TEXT         NULL COMMENT 'Fußzeile (HTML) für E-Mails und PDF',
  logo_file_id        CHAR(36)     NULL,
  updated_by_user_id  CHAR(36)     NULL,
  updated_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_message_settings_logo FOREIGN KEY (logo_file_id) REFERENCES files (id),
  CONSTRAINT fk_message_settings_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO message_settings (id, reminder_days) VALUES (1, 3);

-- Erinnerung an fehlende Nachweise nur einmal
ALTER TABLE booking_participant_requirements ADD COLUMN reminded_at DATETIME(3) NULL AFTER reviewed_by_user_id;
