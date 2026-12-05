-- Farbe für Orte, nur für die Ausgabe (Badge). NULL = vom übergeordneten Ort geerbt.
-- badge_fg NULL = Textfarbe automatisch (Schwarz oder Weiß, je nach Hintergrund).
ALTER TABLE locations
  ADD COLUMN badge_bg CHAR(7) NULL COMMENT '#rrggbb' AFTER capacity,
  ADD COLUMN badge_fg CHAR(7) NULL COMMENT '#rrggbb, NULL = automatisch' AFTER badge_bg;
