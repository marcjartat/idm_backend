-- Räume anfragen (Modul room-booking): Richtpreise je Raum bzw. Kombination und die Anfragen selbst.
ALTER TABLE bookable_rooms
  ADD COLUMN is_active TINYINT(1) NOT NULL DEFAULT 1 COMMENT '0 = nicht mehr freigegeben, Preise bleiben erhalten',
  ADD COLUMN price_day_cents INT UNSIGNED NULL,
  ADD COLUMN price_hour_cents INT UNSIGNED NULL;
ALTER TABLE room_combinations
  ADD COLUMN price_day_cents INT UNSIGNED NULL,
  ADD COLUMN price_hour_cents INT UNSIGNED NULL;

CREATE TABLE room_requests (
  id                   CHAR(36)      NOT NULL PRIMARY KEY,
  number               VARCHAR(30)   NOT NULL,
  access_token         VARCHAR(64)   NOT NULL,
  status               VARCHAR(20)   NOT NULL DEFAULT 'requested' COMMENT 'requested | confirmed | declined | cancelled',
  location_id          CHAR(36)      NULL COMMENT 'einzelner Raum, sonst combination_id',
  combination_id       CHAR(36)      NULL,
  first_date           DATE          NOT NULL,
  start_time           TIME          NULL COMMENT 'NULL = ab Tagesbeginn',
  last_date            DATE          NOT NULL,
  end_time             TIME          NULL COMMENT 'NULL = bis Tagesende',
  persons              INT UNSIGNED  NULL,
  first_name           VARCHAR(100)  NOT NULL,
  last_name            VARCHAR(100)  NOT NULL,
  company              VARCHAR(200)  NULL,
  email                VARCHAR(255)  NULL COMMENT 'leer nur bei Anfragen, die das Team anlegt',
  phone                VARCHAR(50)   NULL,
  message              TEXT          NULL,
  price_cents          INT UNSIGNED  NULL COMMENT 'offen: Richtpreis, bestätigt: vereinbart, NULL = auf Anfrage',
  currency             CHAR(3)       NOT NULL,
  reply                TEXT          NULL COMMENT 'Nachricht an die anfragende Person bei Zusage, Absage oder Storno',
  staff_note           TEXT          NULL,
  lang                 VARCHAR(10)   NOT NULL DEFAULT 'de',
  source               VARCHAR(10)   NOT NULL COMMENT 'public | api | admin',
  privacy_accepted_at  DATETIME(3)   NULL,
  decided_at           DATETIME(3)   NULL,
  updated_by_user_id   CHAR(36)      NULL,
  created_at           DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at           DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY ux_room_requests_number (number),
  UNIQUE KEY ux_room_requests_token (access_token),
  KEY ix_room_requests_dates (status, first_date, last_date),
  CONSTRAINT fk_room_requests_location FOREIGN KEY (location_id) REFERENCES locations (id),
  CONSTRAINT fk_room_requests_combination FOREIGN KEY (combination_id) REFERENCES room_combinations (id),
  CONSTRAINT fk_room_requests_user FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
