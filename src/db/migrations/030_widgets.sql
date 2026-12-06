-- Widgets für fremde Webseiten (Modul widgets): benannte Erscheinungsbilder und erlaubte Webseiten.
-- Ein Einbaucode nennt das Erscheinungsbild über seinen Schlüssel (data-theme="hauptseite").
-- settings: Farben, Schrift, Größe, Rundung, Abstände, hell/dunkel, Darstellung der Liste (JSON, siehe widgets.service.js).

CREATE TABLE widget_themes (
  id                  CHAR(36)      NOT NULL,
  theme_key           VARCHAR(40)   NOT NULL COMMENT 'im Einbaucode, a-z 0-9 -',
  name                VARCHAR(100)  NOT NULL,
  settings            JSON          NOT NULL,
  created_by_user_id  CHAR(36)      NULL,
  updated_by_user_id  CHAR(36)      NULL,
  created_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_widget_themes_key (theme_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Eine Zeile je Instanz. allowed_origins: eine Adresse je Zeile (https://www.firma.at); leer = überall erlaubt.
CREATE TABLE widget_settings (
  id                  TINYINT       NOT NULL DEFAULT 1,
  allowed_origins     TEXT          NULL,
  updated_by_user_id  CHAR(36)      NULL,
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO widget_settings (id, allowed_origins) VALUES (1, NULL);
INSERT INTO widget_themes (id, theme_key, name, settings) VALUES (UUID(), 'standard', 'Standard', JSON_OBJECT());
