-- Mehrsprachigkeit, Schritt 3: eigene Texte der Nachrichtenvorlagen je Sprache.
-- Deutsch steht weiter in message_templates. Fehlt hier eine Sprache, gilt die mitgelieferte
-- Übersetzung (src/modules/messages/templates.i18n.js), sonst der deutsche Text.

CREATE TABLE IF NOT EXISTS message_template_translations (
  template_key       VARCHAR(50)  NOT NULL,
  lang               VARCHAR(10)  NOT NULL,
  subject            VARCHAR(255) NOT NULL,
  body               MEDIUMTEXT   NOT NULL COMMENT 'HTML aus dem Editor, mit Platzhaltern {{name}}',
  updated_by_user_id CHAR(36)     NULL,
  updated_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (template_key, lang),
  CONSTRAINT fk_message_template_translations_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
