-- Trägt das Team einen Auftrag nach einem Anruf ein, gibt es nicht immer eine E-Mail-Adresse.
ALTER TABLE orders MODIFY COLUMN email VARCHAR(320) NULL COMMENT 'leer nur, wenn das Team ohne Adresse einträgt';
