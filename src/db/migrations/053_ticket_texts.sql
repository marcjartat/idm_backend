-- Texte und Links: Hinweise zu Tickets mit QR-Code (Seite der Buchung, Tickets-PDF, eigene Frontends).

INSERT INTO site_texts (id, text_key, label, note, text_format, body, is_system, module, sort_order) VALUES
  ('c0de0000-0000-4000-8000-000000000044', 'booking_tickets_note', 'Tickets: Hinweis',
   'Unter den Tickets mit QR-Code auf der Seite der Buchung, auf jedem Ticket im PDF und auf der Seite, die sich beim Scannen ohne Anmeldung öffnet. Leer = kein Hinweis.', 'html',
   '<p>Bitte zeigen Sie diesen Code beim Einlass bzw. Check-in vor.</p>', 1, 'bookings', 284),
  ('c0de0000-0000-4000-8000-000000000045', 'booking_tickets_pending', 'Tickets: noch nicht bestätigt',
   'Auf der Seite der Buchung, wenn es Tickets mit QR-Code gibt, die Buchung aber noch nicht bestätigt ist (Anfrage, Freigabe, Warteliste, Zahlung offen). Leer = kein Hinweis.', 'html',
   '<p>Ihre Tickets mit QR-Code erhalten Sie, sobald die Buchung bestätigt ist.</p>', 1, 'bookings', 286);

INSERT INTO site_text_translations (text_id, lang, body) VALUES
  ('c0de0000-0000-4000-8000-000000000044', 'en', '<p>Please show this code at entry or check-in.</p>'),
  ('c0de0000-0000-4000-8000-000000000044', 'it', '<p>Mostri questo codice all’ingresso o al check-in.</p>'),
  ('c0de0000-0000-4000-8000-000000000044', 'es', '<p>Muestre este código en la entrada o en el check-in.</p>'),
  ('c0de0000-0000-4000-8000-000000000045', 'en', '<p>You will receive your tickets with QR code as soon as your booking is confirmed.</p>'),
  ('c0de0000-0000-4000-8000-000000000045', 'it', '<p>Riceverà i suoi biglietti con codice QR non appena la prenotazione sarà confermata.</p>'),
  ('c0de0000-0000-4000-8000-000000000045', 'es', '<p>Recibirá sus entradas con código QR en cuanto se confirme su reserva.</p>');
