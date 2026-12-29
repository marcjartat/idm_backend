-- Bisherige Preise pro Tag und Stunde als Preiszeilen der Gruppe „Standard“ (sonst der ersten) übernehmen.
-- Steuersatz: was am Raum, seinem Stockwerk oder Standort eingestellt war, sonst 20 %.
-- Nur, was noch fehlt: nach einem Abbruch gefahrlos wiederholbar.
INSERT INTO room_pricing (id, location_id, mode)
SELECT UUID(), b.location_id, 'prices' FROM bookable_rooms b
WHERE (b.price_day_cents IS NOT NULL OR b.price_hour_cents IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM room_pricing p WHERE p.location_id = b.location_id);

INSERT INTO room_pricing (id, combination_id, mode)
SELECT UUID(), c.id, 'prices' FROM room_combinations c
WHERE (c.price_day_cents IS NOT NULL OR c.price_hour_cents IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM room_pricing p WHERE p.combination_id = c.id);

INSERT INTO room_prices (id, pricing_id, price_group_id, unit, amount_cents, tax_rate, sort_order)
SELECT UUID(), x.pricing_id, g.id, x.unit, x.amount_cents, x.tax_rate, x.sort_order
FROM (
  SELECT p.id AS pricing_id, 'day' AS unit, b.price_day_cents AS amount_cents, 0 AS sort_order, COALESCE(r0.tax_rate, r1.tax_rate, r2.tax_rate, r3.tax_rate, 20) AS tax_rate
  FROM room_pricing p JOIN bookable_rooms b ON b.location_id = p.location_id JOIN locations l0 ON l0.id = b.location_id
    LEFT JOIN locations l1 ON l1.id = l0.parent_id LEFT JOIN locations l2 ON l2.id = l1.parent_id
    LEFT JOIN room_rules r0 ON r0.location_id = l0.id LEFT JOIN room_rules r1 ON r1.location_id = l1.id
    LEFT JOIN room_rules r2 ON r2.location_id = l2.id LEFT JOIN room_rules r3 ON r3.location_id = l2.parent_id
  UNION ALL
  SELECT p.id, 'hour', b.price_hour_cents, 1, COALESCE(r0.tax_rate, r1.tax_rate, r2.tax_rate, r3.tax_rate, 20)
  FROM room_pricing p JOIN bookable_rooms b ON b.location_id = p.location_id JOIN locations l0 ON l0.id = b.location_id
    LEFT JOIN locations l1 ON l1.id = l0.parent_id LEFT JOIN locations l2 ON l2.id = l1.parent_id
    LEFT JOIN room_rules r0 ON r0.location_id = l0.id LEFT JOIN room_rules r1 ON r1.location_id = l1.id
    LEFT JOIN room_rules r2 ON r2.location_id = l2.id LEFT JOIN room_rules r3 ON r3.location_id = l2.parent_id
  UNION ALL
  SELECT p.id, 'day', c.price_day_cents, 0, COALESCE(r.tax_rate, 20)
  FROM room_pricing p JOIN room_combinations c ON c.id = p.combination_id LEFT JOIN room_rules r ON r.combination_id = c.id
  UNION ALL
  SELECT p.id, 'hour', c.price_hour_cents, 1, COALESCE(r.tax_rate, 20)
  FROM room_pricing p JOIN room_combinations c ON c.id = p.combination_id LEFT JOIN room_rules r ON r.combination_id = c.id
) x
JOIN (SELECT id FROM price_groups ORDER BY slug = 'standard' DESC, sort_order, label LIMIT 1) g
WHERE x.amount_cents IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM room_prices q WHERE q.pricing_id = x.pricing_id AND q.unit = x.unit);
