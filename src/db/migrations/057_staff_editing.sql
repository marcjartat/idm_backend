-- Ändern durch die Redaktion
-- Buchungsfragen: wer nach dem Buchen ändern darf (die Redaktion darf immer)
ALTER TABLE booking_questions
  ADD COLUMN edit_mode VARCHAR(20) NOT NULL DEFAULT 'booker'
    COMMENT 'booker (Buchende und Redaktion) | staff (nur Redaktion; beim Buchen gefragt) | internal (nur intern, nicht im Buchungsformular, für Kund:innen unsichtbar)'
    AFTER scope;

-- Nachweise: von der Redaktion erfasst (statt von den Buchenden eingereicht)
ALTER TABLE booking_participant_requirements
  ADD COLUMN entered_by_user_id CHAR(36) NULL AFTER reviewed_by_user_id,
  ADD CONSTRAINT fk_bpr_entered_by FOREIGN KEY (entered_by_user_id) REFERENCES users (id) ON DELETE SET NULL;
