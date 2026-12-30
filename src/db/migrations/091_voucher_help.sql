-- Hinweis unter dem Gutscheinfeld: Der Code zählt jetzt schon in der Zusammenfassung vor dem Absenden.
-- Nur, wo noch der mitgelieferte Text steht.
UPDATE site_texts SET body = '<p>Der Code wird geprüft und in der Zusammenfassung berücksichtigt.</p>'
WHERE text_key = 'voucher_help' AND body = '<p>Der Code wird beim Absenden geprüft und angerechnet.</p>';

UPDATE site_text_translations SET body = '<p>The code is checked and taken into account in the summary.</p>'
WHERE text_id = 'c0de0000-0000-4000-8000-000000000038' AND lang = 'en' AND body = '<p>The code is checked and applied when you submit.</p>';

UPDATE site_text_translations SET body = '<p>Il codice viene verificato e considerato nel riepilogo.</p>'
WHERE text_id = 'c0de0000-0000-4000-8000-000000000038' AND lang = 'it' AND body = '<p>Il codice viene verificato e applicato all’invio.</p>';

UPDATE site_text_translations SET body = '<p>El código se comprueba y se tiene en cuenta en el resumen.</p>'
WHERE text_id = 'c0de0000-0000-4000-8000-000000000038' AND lang = 'es' AND body = '<p>El código se comprueba y aplica al enviar.</p>';
