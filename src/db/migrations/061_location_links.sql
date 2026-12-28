-- Zugänge zwischen Orten (Modul floor-plans): Grundlage für „welcher Raum ist noch erreichbar, wenn ein anderer belegt ist“.
CREATE TABLE location_links (
  id                  CHAR(36)     NOT NULL PRIMARY KEY,
  location_id         CHAR(36)     NOT NULL,
  other_location_id   CHAR(36)     NULL COMMENT 'NULL = Eingang von außen',
  plan_id             CHAR(36)     NULL COMMENT 'Plan, zu dem x und y gehören; NULL = Lage wird aus den Flächen berechnet',
  x                   DOUBLE       NULL,
  y                   DOUBLE       NULL,
  created_by_user_id  CHAR(36)     NULL,
  created_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_location_links (location_id, other_location_id),
  KEY ix_location_links_other (other_location_id),
  CONSTRAINT fk_location_links_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE,
  CONSTRAINT fk_location_links_other FOREIGN KEY (other_location_id) REFERENCES locations (id) ON DELETE CASCADE,
  CONSTRAINT fk_location_links_plan FOREIGN KEY (plan_id) REFERENCES floor_plans (id) ON DELETE SET NULL,
  CONSTRAINT fk_location_links_created_by FOREIGN KEY (created_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Durchgangsräume (Foyer, Gang, Stiege): dürfen immer durchquert werden, auch wenn sie belegt sind
CREATE TABLE location_passages (
  location_id  CHAR(36)  NOT NULL PRIMARY KEY,
  CONSTRAINT fk_location_passages_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
