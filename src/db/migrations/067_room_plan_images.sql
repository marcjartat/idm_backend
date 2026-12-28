-- Planbild je Ort für „Räume anfragen“ auf der Webseite (Modul room-booking), unabhängig vom Modul Raumpläne und ohne eingezeichnete Räume.
CREATE TABLE room_plan_images (
  location_id         CHAR(36)     NOT NULL PRIMARY KEY,
  file_id             CHAR(36)     NOT NULL,
  view_x              DOUBLE       NOT NULL DEFAULT 0,
  view_y              DOUBLE       NOT NULL DEFAULT 0,
  view_width          DOUBLE       NOT NULL,
  view_height         DOUBLE       NOT NULL,
  updated_by_user_id  CHAR(36)     NULL,
  updated_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_room_plan_images_location FOREIGN KEY (location_id) REFERENCES locations (id),
  CONSTRAINT fk_room_plan_images_file FOREIGN KEY (file_id) REFERENCES files (id),
  CONSTRAINT fk_room_plan_images_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
