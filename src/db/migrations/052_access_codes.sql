-- Codes mit hinterlegter Aktion (lib/codes.js): ein QR-Code führt auf /c/<token>, das Backend löst die
-- Aktion des Codes aus (z. B. Check-in). Jeder Scan landet im Protokoll; Anwesenheit = Auswertung davon.
-- Tickets: an der Buchungsart wählbar, je teilnehmender Person bzw. je Platz ein Code.

CREATE TABLE access_codes (
  id CHAR(36) NOT NULL,
  token VARCHAR(64) NOT NULL COMMENT 'geheim, steht im QR-Code',
  action VARCHAR(50) NOT NULL COMMENT 'Aktion, die ein Modul anmeldet, z. B. checkin',
  ref_type VARCHAR(30) NOT NULL COMMENT 'wozu der Code gehört, z. B. booking',
  ref_id CHAR(36) NOT NULL,
  target_type VARCHAR(30) NULL COMMENT 'genauer: participant (Person) oder seat (Platz bei „nur Anzahl“)',
  target_id CHAR(36) NULL,
  seq INT NULL COMMENT 'laufende Nummer innerhalb von ref (Platz 1, 2, …)',
  options VARCHAR(1000) NULL COMMENT 'Einstellungen der Aktion als JSON',
  valid_from DATETIME(3) NULL,
  valid_until DATETIME(3) NULL,
  revoked_at DATETIME(3) NULL,
  revoked_reason VARCHAR(100) NULL,
  sent_at DATETIME(3) NULL COMMENT 'an die Person verschickt',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_access_codes_token (token),
  KEY ix_access_codes_ref (ref_type, ref_id),
  KEY ix_access_codes_target (target_type, target_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE access_code_scans (
  id CHAR(36) NOT NULL,
  code_id CHAR(36) NOT NULL,
  action VARCHAR(50) NOT NULL,
  result VARCHAR(20) NOT NULL COMMENT 'ok, repeat, invalid, revoked, expired, refused',
  day DATE NULL COMMENT 'Tag vor Ort (Zeitzone des Termins), für Aktionen „einmal pro Tag“',
  manual TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'in der Verwaltung von Hand erfasst',
  note VARCHAR(255) NULL,
  user_id CHAR(36) NULL,
  undone_at DATETIME(3) NULL COMMENT 'zurückgenommen',
  undone_by_user_id CHAR(36) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_access_code_scans_code (code_id, day),
  CONSTRAINT fk_access_code_scans_code FOREIGN KEY (code_id) REFERENCES access_codes (id) ON DELETE CASCADE,
  CONSTRAINT fk_access_code_scans_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_access_code_scans_undone FOREIGN KEY (undone_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE event_booking
  ADD COLUMN ticket_action VARCHAR(50) NULL COMMENT 'Tickets mit Code und dieser Aktion (lib/codes), NULL = keine' AFTER approval_required,
  ADD COLUMN ticket_mail TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Ticket per Mail an jede teilnehmende Person' AFTER ticket_action;

ALTER TABLE event_occurrence_booking
  ADD COLUMN ticket_action VARCHAR(50) NULL AFTER approval_required,
  ADD COLUMN ticket_mail TINYINT(1) NOT NULL DEFAULT 0 AFTER ticket_action;
