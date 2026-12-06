-- Private Dateien (z. B. Nachweise): nicht über /files/:id abrufbar, nur über die Seiten des jeweiligen Moduls
ALTER TABLE files ADD COLUMN is_private TINYINT(1) NOT NULL DEFAULT 0 AFTER caption;
