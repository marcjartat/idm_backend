-- Neuer Bereich „Aufträge“ (gemeinsame Liste): Wer Buchungen oder die Raumbuchung ansehen darf, bekommt ihn dazu.
INSERT IGNORE INTO user_permissions (user_id, area, level)
  SELECT DISTINCT user_id, 'orders', 'read' FROM user_permissions WHERE area IN ('bookings', 'rooms');
