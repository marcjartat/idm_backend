-- Hinweistexte zu „Freigabe notwendig“ als vorgegebene Bausteine unter „Texte und Links“ (API: /api/config → texts).
-- Die eigenen Seiten des Backends nehmen dieselben Texte; leer = kein Hinweis.

INSERT INTO site_texts (id, text_key, label, note, text_format, body, is_system, sort_order) VALUES
  ('c0de0000-0000-4000-8000-000000000004', 'booking_approval', 'Freigabe: Hinweis im Buchungsformular',
   'Im Buchungsformular, wenn die Veranstaltung eine Freigabe verlangt.', 'html',
   '<p>Ihre Buchung wird von uns geprüft und freigegeben. Die Plätze sind bis dahin für Sie reserviert; fix ist die Buchung mit unserer Bestätigung.</p>', 1, 40),
  ('c0de0000-0000-4000-8000-000000000005', 'booking_approval_online', 'Freigabe: Zusatz bei Online-Zahlung (Formular)',
   'Im Buchungsformular bei der Bezahlung, wenn online bezahlt werden kann und eine Freigabe nötig ist.', 'html',
   '<p>Online bezahlt wird nach unserer Bestätigung; den Link schicken wir Ihnen mit der Bestätigung.</p>', 1, 50),
  ('c0de0000-0000-4000-8000-000000000006', 'booking_received_thanks', 'Freigabe: Danke nach dem Absenden',
   'Gleich nach dem Absenden einer Buchung, die auf die Freigabe wartet (Status „eingegangen“).', 'html',
   '<p><b>Danke, Ihre Buchung ist bei uns eingegangen.</b> Wir prüfen sie und bestätigen sie so bald wie möglich.</p>', 1, 60),
  ('c0de0000-0000-4000-8000-000000000007', 'booking_received', 'Freigabe: Hinweis auf der Seite der Buchung',
   'Auf der Seite der Buchung, solange sie auf die Freigabe wartet.', 'html',
   '<p>Ihre Plätze sind reserviert. Fix ist die Buchung erst mit unserer Bestätigung.</p>', 1, 70),
  ('c0de0000-0000-4000-8000-000000000008', 'booking_received_online', 'Freigabe: Zusatz bei Online-Zahlung (Seite der Buchung)',
   'Auf der Seite der Buchung, solange sie auf die Freigabe wartet und online bezahlt werden soll.', 'html',
   '<p>Online bezahlen können Sie nach der Bestätigung; den Link schicken wir Ihnen mit.</p>', 1, 80);

INSERT INTO site_text_translations (text_id, lang, body) VALUES
  ('c0de0000-0000-4000-8000-000000000004', 'en', '<p>We review and approve each booking. Your places are reserved until then; the booking is fixed once we confirm it.</p>'),
  ('c0de0000-0000-4000-8000-000000000004', 'it', '<p>Verifichiamo e approviamo ogni prenotazione. Fino ad allora i posti sono riservati per te; la prenotazione è definitiva con la nostra conferma.</p>'),
  ('c0de0000-0000-4000-8000-000000000004', 'es', '<p>Revisamos y aprobamos cada reserva. Hasta entonces sus plazas quedan reservadas; la reserva es definitiva con nuestra confirmación.</p>'),
  ('c0de0000-0000-4000-8000-000000000005', 'en', '<p>Online payment takes place after we confirm; we will send you the link with the confirmation.</p>'),
  ('c0de0000-0000-4000-8000-000000000005', 'it', '<p>Il pagamento online avviene dopo la nostra conferma; ti invieremo il link insieme alla conferma.</p>'),
  ('c0de0000-0000-4000-8000-000000000005', 'es', '<p>El pago en línea se realiza tras nuestra confirmación; le enviaremos el enlace junto con la confirmación.</p>'),
  ('c0de0000-0000-4000-8000-000000000006', 'en', '<p><b>Thank you, we have received your booking.</b> We will review it and confirm it as soon as possible.</p>'),
  ('c0de0000-0000-4000-8000-000000000006', 'it', '<p><b>Grazie, abbiamo ricevuto la tua prenotazione.</b> La verificheremo e la confermeremo al più presto.</p>'),
  ('c0de0000-0000-4000-8000-000000000006', 'es', '<p><b>Gracias, hemos recibido su reserva.</b> La revisaremos y la confirmaremos lo antes posible.</p>'),
  ('c0de0000-0000-4000-8000-000000000007', 'en', '<p>Your places are reserved. The booking is only fixed once we confirm it.</p>'),
  ('c0de0000-0000-4000-8000-000000000007', 'it', '<p>I tuoi posti sono riservati. La prenotazione è definitiva solo con la nostra conferma.</p>'),
  ('c0de0000-0000-4000-8000-000000000007', 'es', '<p>Sus plazas están reservadas. La reserva solo es definitiva con nuestra confirmación.</p>'),
  ('c0de0000-0000-4000-8000-000000000008', 'en', '<p>You can pay online after confirmation; we will send you the link.</p>'),
  ('c0de0000-0000-4000-8000-000000000008', 'it', '<p>Potrai pagare online dopo la conferma; ti invieremo il link.</p>'),
  ('c0de0000-0000-4000-8000-000000000008', 'es', '<p>Podrá pagar en línea después de la confirmación; le enviaremos el enlace.</p>');
