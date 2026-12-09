-- Mehrsprachigkeit, Schritt 2: Übersetzungen für Kategorien, Orte, Inhaltsfelder, Preisgruppen und
-- Voraussetzungen. Deutsch steht weiter in der Entität selbst. Dazu Land am Ort als ISO-Code.
-- IF NOT EXISTS / bedingte Schritte: Die Datei lässt sich nach einem Abbruch gefahrlos wiederholen.

CREATE TABLE IF NOT EXISTS category_translations (
  category_id        CHAR(36)     NOT NULL,
  lang               VARCHAR(10)  NOT NULL,
  label              VARCHAR(100) NULL,
  updated_by_user_id CHAR(36)     NULL,
  updated_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (category_id, lang),
  CONSTRAINT fk_category_translations_category FOREIGN KEY (category_id) REFERENCES categories (id) ON DELETE CASCADE,
  CONSTRAINT fk_category_translations_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS location_translations (
  location_id        CHAR(36)     NOT NULL,
  lang               VARCHAR(10)  NOT NULL,
  name               VARCHAR(255) NULL,
  directions         TEXT         NULL,
  updated_by_user_id CHAR(36)     NULL,
  updated_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (location_id, lang),
  CONSTRAINT fk_location_translations_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE,
  CONSTRAINT fk_location_translations_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- options: Objekt { "deutscher Auswahlwert": "Übersetzung" }; gespeichert wird immer der deutsche Wert
CREATE TABLE IF NOT EXISTS field_definition_translations (
  field_id           CHAR(36)     NOT NULL,
  lang               VARCHAR(10)  NOT NULL,
  label              VARCHAR(255) NULL,
  help_text          VARCHAR(500) NULL,
  options            JSON         NULL,
  updated_by_user_id CHAR(36)     NULL,
  updated_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (field_id, lang),
  CONSTRAINT fk_field_definition_translations_field FOREIGN KEY (field_id) REFERENCES field_definitions (id) ON DELETE CASCADE,
  CONSTRAINT fk_field_definition_translations_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS price_group_translations (
  price_group_id     CHAR(36)     NOT NULL,
  lang               VARCHAR(10)  NOT NULL,
  label              VARCHAR(100) NULL,
  updated_by_user_id CHAR(36)     NULL,
  updated_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (price_group_id, lang),
  CONSTRAINT fk_price_group_translations_group FOREIGN KEY (price_group_id) REFERENCES price_groups (id) ON DELETE CASCADE,
  CONSTRAINT fk_price_group_translations_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS requirement_translations (
  requirement_id     CHAR(36)      NOT NULL,
  lang               VARCHAR(10)   NOT NULL,
  label              VARCHAR(200)  NULL,
  description        VARCHAR(1000) NULL,
  value_label        VARCHAR(100)  NULL,
  updated_by_user_id CHAR(36)      NULL,
  updated_at         DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (requirement_id, lang),
  CONSTRAINT fk_requirement_translations_requirement FOREIGN KEY (requirement_id) REFERENCES requirements (id) ON DELETE CASCADE,
  CONSTRAINT fk_requirement_translations_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS event_requirement_note_translations (
  event_id           CHAR(36)    NOT NULL,
  lang               VARCHAR(10) NOT NULL,
  note               MEDIUMTEXT  NULL,
  updated_by_user_id CHAR(36)    NULL,
  updated_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (event_id, lang),
  CONSTRAINT fk_event_requirement_note_translations_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE,
  CONSTRAINT fk_event_requirement_note_translations_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Übersetzte Werte von Inhaltsfeldern (Text und Text mit Formatierung). Deutsch bleibt in den Wertetabellen
-- der Ziele. Kein Fremdschlüssel auf den Eintrag, weil die Ziele verschieden sind; das Modul räumt beim
-- Leeren des deutschen Werts mit auf.
CREATE TABLE IF NOT EXISTS field_value_translations (
  entity_type        VARCHAR(64) NOT NULL,
  entity_id          CHAR(36)    NOT NULL,
  field_id           CHAR(36)    NOT NULL,
  lang               VARCHAR(10) NOT NULL,
  value              MEDIUMTEXT  NOT NULL,
  updated_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (entity_type, entity_id, field_id, lang),
  KEY ix_field_value_translations_field (field_id),
  CONSTRAINT fk_field_value_translations_field FOREIGN KEY (field_id) REFERENCES field_definitions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Land am Ort: ISO-Code statt Name. Bekannte Namen werden umgestellt, unbekannte bleiben leer.
SET @has := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'locations' AND COLUMN_NAME = 'country_code');
SET @sql := IF(@has = 0, 'ALTER TABLE locations ADD COLUMN country_code CHAR(2) NULL COMMENT ''ISO 3166-1 alpha-2'' AFTER city', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @has := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'locations' AND COLUMN_NAME = 'country');
SET @sql := IF(@has = 1, 'UPDATE locations SET country_code = CASE
    WHEN country IS NULL OR TRIM(country) = '''' THEN NULL
    WHEN UPPER(TRIM(country)) REGEXP ''^[A-Z]{2}$'' THEN UPPER(TRIM(country))
    WHEN TRIM(country) IN (''Österreich'', ''Oesterreich'', ''Austria'') THEN ''AT''
    WHEN TRIM(country) IN (''Deutschland'', ''Germany'') THEN ''DE''
    WHEN TRIM(country) IN (''Schweiz'', ''Switzerland'') THEN ''CH''
    WHEN TRIM(country) IN (''Italien'', ''Italy'', ''Italia'') THEN ''IT''
    WHEN TRIM(country) IN (''Spanien'', ''Spain'', ''España'') THEN ''ES''
    WHEN TRIM(country) IN (''Frankreich'', ''France'') THEN ''FR''
    WHEN TRIM(country) = ''Liechtenstein'' THEN ''LI''
    WHEN TRIM(country) IN (''Slowenien'', ''Slovenia'') THEN ''SI''
    WHEN TRIM(country) IN (''Ungarn'', ''Hungary'') THEN ''HU''
    WHEN TRIM(country) IN (''Tschechien'', ''Czechia'') THEN ''CZ''
    WHEN TRIM(country) IN (''Slowakei'', ''Slovakia'') THEN ''SK''
    WHEN TRIM(country) IN (''Niederlande'', ''Netherlands'') THEN ''NL''
    WHEN TRIM(country) IN (''Belgien'', ''Belgium'') THEN ''BE''
    WHEN TRIM(country) IN (''Luxemburg'', ''Luxembourg'') THEN ''LU''
    WHEN TRIM(country) IN (''Polen'', ''Poland'') THEN ''PL''
    WHEN TRIM(country) IN (''Kroatien'', ''Croatia'') THEN ''HR''
    ELSE NULL END', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF(@has = 1, 'ALTER TABLE locations DROP COLUMN country', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
