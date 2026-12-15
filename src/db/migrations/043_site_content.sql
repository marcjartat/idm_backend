-- Modul site-content („Texte und Links“): Textbausteine, Links, allgemeiner Kontakt und Seitenname,
-- übersetzbar, für eigene Frontends in GET /api/config und für die eigenen öffentlichen Seiten.
-- Die Einleitung der Liste zieht aus den Widgets hierher (Baustein list_intro); die alten Spalten bleiben unbenutzt stehen.

CREATE TABLE site_texts (
  id                  CHAR(36)      NOT NULL PRIMARY KEY,
  text_key            VARCHAR(50)   NOT NULL COMMENT 'Schlüssel in der API (texts.<schlüssel>)',
  label               VARCHAR(100)  NOT NULL COMMENT 'Bezeichnung in der Verwaltung',
  note                VARCHAR(255)  NULL     COMMENT 'Hinweis für die Redaktion, z. B. Platzhalter',
  text_format         VARCHAR(10)   NOT NULL DEFAULT 'html' COMMENT 'html (formatiert) oder plain (reiner Text)',
  body                TEXT          NULL,
  is_system           TINYINT(1)    NOT NULL DEFAULT 0 COMMENT 'vom Backend vorgegeben: Schlüssel fest, nicht löschbar',
  sort_order          INT           NOT NULL DEFAULT 0,
  updated_by_user_id  CHAR(36)      NULL,
  created_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_site_texts_key (text_key),
  CONSTRAINT fk_site_texts_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE site_text_translations (
  text_id            CHAR(36)      NOT NULL,
  lang               VARCHAR(10)   NOT NULL,
  body               TEXT          NULL,
  updated_by_user_id CHAR(36)      NULL,
  updated_at         DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (text_id, lang),
  CONSTRAINT fk_site_text_translations_text FOREIGN KEY (text_id) REFERENCES site_texts (id) ON DELETE CASCADE,
  CONSTRAINT fk_site_text_translations_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE site_links (
  id                  CHAR(36)      NOT NULL PRIMARY KEY,
  link_key            VARCHAR(50)   NOT NULL COMMENT 'Schlüssel in der API (links[].key)',
  label               VARCHAR(100)  NOT NULL,
  url                 VARCHAR(500)  NULL     COMMENT 'leer = Link wird nicht ausgegeben',
  is_system           TINYINT(1)    NOT NULL DEFAULT 0,
  sort_order          INT           NOT NULL DEFAULT 0,
  updated_by_user_id  CHAR(36)      NULL,
  created_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_site_links_key (link_key),
  CONSTRAINT fk_site_links_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE site_link_translations (
  link_id            CHAR(36)      NOT NULL,
  lang               VARCHAR(10)   NOT NULL,
  label              VARCHAR(100)  NULL,
  url                VARCHAR(500)  NULL COMMENT 'eigene Adresse für diese Sprache, sonst die deutsche',
  updated_by_user_id CHAR(36)      NULL,
  updated_at         DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (link_id, lang),
  CONSTRAINT fk_site_link_translations_link FOREIGN KEY (link_id) REFERENCES site_links (id) ON DELETE CASCADE,
  CONSTRAINT fk_site_link_translations_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Seitenname und allgemeiner Kontakt (eine Zeile)
CREATE TABLE site_settings (
  id                  TINYINT       NOT NULL DEFAULT 1,
  site_name           VARCHAR(150)  NULL,
  contact_name        VARCHAR(150)  NULL,
  contact_email       VARCHAR(255)  NULL,
  contact_phone       VARCHAR(50)   NULL,
  updated_by_user_id  CHAR(36)      NULL,
  updated_at          DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT fk_site_settings_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE site_settings_translations (
  settings_id        TINYINT       NOT NULL,
  lang               VARCHAR(10)   NOT NULL,
  site_name          VARCHAR(150)  NULL,
  contact_name       VARCHAR(150)  NULL,
  updated_by_user_id CHAR(36)      NULL,
  updated_at         DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (settings_id, lang),
  CONSTRAINT fk_site_settings_translations_settings FOREIGN KEY (settings_id) REFERENCES site_settings (id) ON DELETE CASCADE,
  CONSTRAINT fk_site_settings_translations_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO site_settings (id) VALUES (1);

-- Vorgegebene Bausteine; die Einleitung der Liste mit dem bisherigen Text aus den Widgets
INSERT INTO site_texts (id, text_key, label, note, text_format, body, is_system, sort_order) VALUES
  ('c0de0000-0000-4000-8000-000000000001', 'list_intro', 'Einleitung der Liste',
   'Über der Liste der Veranstaltungen (öffentliche Seite, Widget, eigene Frontends).', 'html',
   (SELECT list_intro FROM widget_settings WHERE id = 1), 1, 10),
  ('c0de0000-0000-4000-8000-000000000002', 'booking_intro', 'Einleitung des Buchungsformulars',
   'Über dem Buchungsformular. Platzhalter: {deadline} = Anmeldefrist; Absätze mit Platzhalter ohne Wert entfallen.', 'html', NULL, 1, 20),
  ('c0de0000-0000-4000-8000-000000000003', 'request_intro', 'Einleitung der Anfrage',
   'Über dem Formular für Anfragen ohne Termin.', 'html', NULL, 1, 30);

INSERT INTO site_text_translations (text_id, lang, body, updated_by_user_id)
  SELECT 'c0de0000-0000-4000-8000-000000000001', lang, list_intro, updated_by_user_id
    FROM widget_settings_translations WHERE settings_id = 1 AND list_intro IS NOT NULL;

-- Vorgegebene Links (ohne Adresse, bis sie gepflegt ist). terms und privacy steuern die Häkchen beim Buchen.
INSERT INTO site_links (id, link_key, label, is_system, sort_order) VALUES
  ('c0de0001-0000-4000-8000-000000000001', 'imprint', 'Impressum',            1, 10),
  ('c0de0001-0000-4000-8000-000000000002', 'privacy', 'Datenschutzerklärung', 1, 20),
  ('c0de0001-0000-4000-8000-000000000003', 'terms',   'Teilnahmebedingungen', 1, 30),
  ('c0de0001-0000-4000-8000-000000000004', 'cookies', 'Cookies',              1, 40);

INSERT INTO site_link_translations (link_id, lang, label) VALUES
  ('c0de0001-0000-4000-8000-000000000001', 'en', 'Legal notice'),
  ('c0de0001-0000-4000-8000-000000000001', 'it', 'Note legali'),
  ('c0de0001-0000-4000-8000-000000000001', 'es', 'Aviso legal'),
  ('c0de0001-0000-4000-8000-000000000002', 'en', 'Privacy policy'),
  ('c0de0001-0000-4000-8000-000000000002', 'it', 'Informativa sulla privacy'),
  ('c0de0001-0000-4000-8000-000000000002', 'es', 'Política de privacidad'),
  ('c0de0001-0000-4000-8000-000000000003', 'en', 'Terms and conditions'),
  ('c0de0001-0000-4000-8000-000000000003', 'it', 'Condizioni di partecipazione'),
  ('c0de0001-0000-4000-8000-000000000003', 'es', 'Condiciones de participación'),
  ('c0de0001-0000-4000-8000-000000000004', 'en', 'Cookies'),
  ('c0de0001-0000-4000-8000-000000000004', 'it', 'Cookie'),
  ('c0de0001-0000-4000-8000-000000000004', 'es', 'Cookies');
