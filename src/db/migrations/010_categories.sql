-- Optionales Modul categories: Kategorien mit Farbe, je Entität eine eigene Liste
-- (entity_type, z. B. 'event'). Zuordnungen liegen je Entität in einer eigenen Tabelle,
-- damit Fremdschlüssel und Löschen per CASCADE funktionieren.
-- IF NOT EXISTS: MySQL schreibt Schemaänderungen sofort fest; so lässt sich die Datei
-- nach einem Abbruch gefahrlos wiederholen.

CREATE TABLE IF NOT EXISTS categories (
  id                 CHAR(36)     NOT NULL PRIMARY KEY,
  entity_type        VARCHAR(64)  NOT NULL,
  label              VARCHAR(100) NOT NULL,
  slug               VARCHAR(100) NOT NULL COMMENT 'für Filter, z. B. /api/events?category=…',
  badge_bg           CHAR(7)      NULL COMMENT '#rrggbb; NULL = neutral',
  badge_fg           CHAR(7)      NULL COMMENT '#rrggbb; NULL = automatisch',
  sort_order         INT          NOT NULL DEFAULT 0 COMMENT 'auch Reihenfolge der Badges an einem Eintrag',
  is_active          TINYINT(1)   NOT NULL DEFAULT 1,
  created_by_user_id CHAR(36)     NULL,
  updated_by_user_id CHAR(36)     NULL,
  created_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_categories_slug (entity_type, slug),
  CONSTRAINT fk_categories_created_by FOREIGN KEY (created_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_categories_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Zuordnung Veranstaltung ↔ Kategorie (Ziel 'event'). Termine erben die Kategorien ihrer Veranstaltung.
CREATE TABLE IF NOT EXISTS event_categories (
  event_id    CHAR(36)    NOT NULL,
  category_id CHAR(36)    NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (event_id, category_id),
  KEY ix_event_categories_category (category_id),
  CONSTRAINT fk_event_categories_event    FOREIGN KEY (event_id)    REFERENCES events (id) ON DELETE CASCADE,
  CONSTRAINT fk_event_categories_category FOREIGN KEY (category_id) REFERENCES categories (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
