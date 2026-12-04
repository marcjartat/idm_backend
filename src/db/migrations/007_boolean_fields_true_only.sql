-- Ja/Nein-Inhaltsfelder speichern nur noch „Ja“ ('1'); kein Eintrag bedeutet „Nein“.
DELETE v FROM event_field_values v
  JOIN field_definitions d ON d.id = v.field_id
 WHERE d.type = 'boolean' AND v.value <> '1';
