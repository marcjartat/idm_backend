-- Modul widgets: Einleitung über der Liste der Veranstaltungen (öffentliche Liste, Widget, GET /api/config).
-- Deutsch in widget_settings, andere Sprachen in widget_settings_translations.

ALTER TABLE widget_settings
  ADD COLUMN list_intro MEDIUMTEXT NULL COMMENT 'Einleitung der Liste (HTML, bereinigt)' AFTER allowed_origins;

CREATE TABLE widget_settings_translations (
  settings_id        TINYINT       NOT NULL,
  lang               VARCHAR(10)   NOT NULL,
  list_intro         MEDIUMTEXT    NULL,
  updated_by_user_id CHAR(36)      NULL,
  updated_at         DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (settings_id, lang),
  CONSTRAINT fk_widget_settings_translations_settings FOREIGN KEY (settings_id) REFERENCES widget_settings (id) ON DELETE CASCADE,
  CONSTRAINT fk_widget_settings_translations_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
