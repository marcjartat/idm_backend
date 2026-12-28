-- Raumpläne (Modul floor-plans): ein Bild (SVG, PNG, JPG, WebP) je Ort, darauf eingezeichnete Flächen, die auf Orte zeigen.
-- Flächen stehen getrennt vom Bild im Koordinatensystem des Plans. So lässt sich das Bild austauschen.
CREATE TABLE floor_plans (
  id                  CHAR(36)     NOT NULL PRIMARY KEY,
  location_id         CHAR(36)     NOT NULL COMMENT 'zeigt diesen Ort, z. B. Standort, Gebäude oder Stockwerk',
  name                VARCHAR(255) NOT NULL,
  file_id             CHAR(36)     NOT NULL,
  view_x              DOUBLE       NOT NULL DEFAULT 0,
  view_y              DOUBLE       NOT NULL DEFAULT 0,
  view_width          DOUBLE       NOT NULL,
  view_height         DOUBLE       NOT NULL,
  sort_order          INT          NOT NULL DEFAULT 0,
  created_by_user_id  CHAR(36)     NULL,
  updated_by_user_id  CHAR(36)     NULL,
  created_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_floor_plans_location (location_id, sort_order),
  CONSTRAINT fk_floor_plans_location FOREIGN KEY (location_id) REFERENCES locations (id),
  CONSTRAINT fk_floor_plans_file FOREIGN KEY (file_id) REFERENCES files (id),
  CONSTRAINT fk_floor_plans_created_by FOREIGN KEY (created_by_user_id) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT fk_floor_plans_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE floor_plan_areas (
  id           CHAR(36)      NOT NULL PRIMARY KEY,
  plan_id      CHAR(36)      NOT NULL,
  location_id  CHAR(36)      NOT NULL,
  path         MEDIUMTEXT    NOT NULL COMMENT 'SVG-Pfad (d)',
  matrix       VARCHAR(200)  NULL COMMENT 'a b c d e f, vom Element des Plans übernommen; NULL = keine',
  created_at   DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_floor_plan_areas_plan (plan_id),
  KEY ix_floor_plan_areas_location (location_id),
  CONSTRAINT fk_floor_plan_areas_plan FOREIGN KEY (plan_id) REFERENCES floor_plans (id) ON DELETE CASCADE,
  CONSTRAINT fk_floor_plan_areas_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
