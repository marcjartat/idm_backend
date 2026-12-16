-- Zwei weitere Hinweistexte für eigene Frontends (Punkte 47 und 48), Wortlaut wie bisher im Frontend.

INSERT INTO site_texts (id, text_key, label, note, text_format, body, is_system, sort_order) VALUES
  ('c0de0000-0000-4000-8000-000000000042', 'booking_thanks_requested_booking', 'Danke: Anmeldung auf Anfrage',
   'Gleich nach dem Absenden einer Anmeldung zu einem Termin mit Buchungsart „Anfrage“. Leer = es gilt „Danke: Anfrage“.', 'html',
   '<p><b>Vielen Dank, Ihre Anmeldung ist eingegangen.</b> Wir prüfen Ihre Angaben und bestätigen sie per E-Mail.</p>', 1, 265),
  ('c0de0000-0000-4000-8000-000000000043', 'voucher_discount', 'Gutschein: Rabattcode eingelöst',
   'Unter den Positionen, wenn ein Rabattcode eingelöst wurde. Platzhalter {code}.', 'html',
   '<p>Rabattcode {code} eingelöst.</p>', 1, 430);

INSERT INTO site_text_translations (text_id, lang, body) VALUES
  ('c0de0000-0000-4000-8000-000000000042', 'en', '<p><b>Thank you, your registration has been received.</b> We will check your details and confirm by email.</p>'),
  ('c0de0000-0000-4000-8000-000000000042', 'it', '<p><b>Grazie, la sua iscrizione è stata ricevuta.</b> Verificheremo i suoi dati e confermeremo via e-mail.</p>'),
  ('c0de0000-0000-4000-8000-000000000042', 'es', '<p><b>Gracias, hemos recibido su inscripción.</b> Revisaremos sus datos y los confirmaremos por correo electrónico.</p>'),
  ('c0de0000-0000-4000-8000-000000000043', 'en', '<p>Discount code {code} applied.</p>'),
  ('c0de0000-0000-4000-8000-000000000043', 'it', '<p>Codice sconto {code} applicato.</p>'),
  ('c0de0000-0000-4000-8000-000000000043', 'es', '<p>Código de descuento {code} aplicado.</p>');
