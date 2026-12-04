-- Kern: Orte als Baum (Standort > Gebäude > Stockwerk > Raum …) mit pflegbaren Ortsarten.

CREATE TABLE location_types (
  id              CHAR(36)     NOT NULL PRIMARY KEY,
  type_key        VARCHAR(64)  NOT NULL,
  label           VARCHAR(100) NOT NULL,
  requires_parent TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '1 = nur unterhalb eines anderen Orts, z. B. Raum',
  is_online       TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '1 = Link statt Adresse',
  sort_order      INT          NOT NULL DEFAULT 0,
  is_active       TINYINT(1)   NOT NULL DEFAULT 1,
  created_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_location_types_key (type_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO location_types (id, type_key, label, requires_parent, is_online, sort_order) VALUES
  ('7c1e0000-0000-4000-8000-000000000001', 'site',     'Standort',  0, 0, 10),
  ('7c1e0000-0000-4000-8000-000000000002', 'building', 'Gebäude',   1, 0, 20),
  ('7c1e0000-0000-4000-8000-000000000003', 'floor',    'Stockwerk', 1, 0, 30),
  ('7c1e0000-0000-4000-8000-000000000004', 'room',     'Raum',      1, 0, 40),
  ('7c1e0000-0000-4000-8000-000000000005', 'online',   'Online',    0, 1, 50);

-- Leere Angaben (NULL) werden live vom übergeordneten Ort geerbt: Adresse (als Ganzes),
-- Zeitzone und Anfahrt. Ganz oben gilt für die Zeitzone die Einstellung der Instanz.
CREATE TABLE locations (
  id                 CHAR(36)     NOT NULL PRIMARY KEY,
  type_id            CHAR(36)     NOT NULL,
  parent_id          CHAR(36)     NULL,
  name               VARCHAR(255) NOT NULL,
  street             VARCHAR(255) NULL,
  postal_code        VARCHAR(20)  NULL,
  city               VARCHAR(120) NULL,
  country            VARCHAR(100) NULL,
  timezone           VARCHAR(64)  NULL COMMENT 'IANA, z. B. Europe/Vienna',
  directions         TEXT         NULL COMMENT 'Anfahrt und Hinweise, bereinigtes HTML, öffentlich',
  capacity           INT UNSIGNED NULL COMMENT 'Richtwert, z. B. Plätze im Raum',
  online_url         VARCHAR(500) NULL COMMENT 'nur bei Online-Orten; nicht öffentlich',
  is_active          TINYINT(1)   NOT NULL DEFAULT 1,
  created_by_user_id CHAR(36)     NULL,
  updated_by_user_id CHAR(36)     NULL,
  created_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_locations_parent (parent_id),
  CONSTRAINT fk_locations_type       FOREIGN KEY (type_id)   REFERENCES location_types (id),
  CONSTRAINT fk_locations_parent     FOREIGN KEY (parent_id) REFERENCES locations (id),
  CONSTRAINT fk_locations_created_by FOREIGN KEY (created_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_locations_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Werte der Inhaltsfelder für Orte (Ziel 'location' im Modul custom-fields)
CREATE TABLE location_field_values (
  location_id CHAR(36)    NOT NULL,
  field_id    CHAR(36)    NOT NULL,
  value       MEDIUMTEXT  NOT NULL,
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (location_id, field_id),
  KEY ix_location_field_values_field (field_id),
  CONSTRAINT fk_location_field_values_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE,
  CONSTRAINT fk_location_field_values_field    FOREIGN KEY (field_id)    REFERENCES field_definitions (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
