-- Maße: eigene Angaben je Ort, Ausmessen je Raumplan (Modul floor-plans). Aus einer bekannten Länge oder Fläche ergeben sich alle Räume des Plans.
ALTER TABLE locations
  ADD COLUMN area_sqm DECIMAL(9,2) NULL COMMENT 'eigene Angabe, geht der Berechnung aus dem Raumplan vor',
  ADD COLUMN length_m DECIMAL(7,2) NULL,
  ADD COLUMN width_m  DECIMAL(7,2) NULL,
  ADD COLUMN height_m DECIMAL(6,2) NULL COMMENT 'Raumhöhe';

ALTER TABLE floor_plan_areas
  ADD COLUMN unit_area   DOUBLE NULL COMMENT 'Fläche in Einheiten des Plans; NULL = noch nicht berechnet',
  ADD COLUMN unit_length DOUBLE NULL COMMENT 'lange Seite des kleinsten umschließenden Rechtecks',
  ADD COLUMN unit_width  DOUBLE NULL;

CREATE TABLE floor_plan_measures (
  id                  CHAR(36)     NOT NULL PRIMARY KEY,
  plan_id             CHAR(36)     NOT NULL,
  location_id         CHAR(36)     NULL COMMENT 'bekannte Fläche dieses Raums, sonst eine Strecke',
  x1                  DOUBLE       NULL,
  y1                  DOUBLE       NULL,
  x2                  DOUBLE       NULL,
  y2                  DOUBLE       NULL,
  value               DOUBLE       NOT NULL COMMENT 'Meter bzw. Quadratmeter',
  created_by_user_id  CHAR(36)     NULL,
  created_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_floor_plan_measures_plan (plan_id),
  CONSTRAINT fk_floor_plan_measures_plan FOREIGN KEY (plan_id) REFERENCES floor_plans (id) ON DELETE CASCADE,
  CONSTRAINT fk_floor_plan_measures_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE,
  CONSTRAINT fk_floor_plan_measures_user FOREIGN KEY (created_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
