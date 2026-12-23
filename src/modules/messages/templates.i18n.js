// Mitgelieferte Übersetzungen der Vorlagen an die buchende Person: { <sprache>: { <key>: { subject, body } } }.
// Platzhalter bleiben wie im Deutschen ({{vorname}} …). Fehlt eine Sprache oder Vorlage, gilt der deutsche Text.
// Eigene Texte je Sprache speichert die Verwaltung in message_template_translations.

const en = {
  participant_ticket: {
    subject: 'Your ticket: {{veranstaltung}}, {{termin}}',
    body: `<p>Dear {{teilnehmer_vorname}} {{teilnehmer_nachname}},</p>
<p>{{vorname}} {{nachname}} {{firma}} has registered you. Your participation is confirmed:</p>
<p><b>{{veranstaltung}}</b><br>{{termin}}<br>{{ort}}</p>
<p>{{zeiten}}</p>
<p>Please show this QR code at check-in (printed or on your phone):</p>
<p>{{ticket}}</p>
<p>We look forward to seeing you!</p>
<p>Kind regards<br>{{absender}}</p>`,
  },
  booking_changed: {
    subject: 'Change to your booking {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>your booking {{buchungsnummer}} for <b>{{veranstaltung}}</b> on {{termin}} has been changed:</p>
<p>{{aenderung}}</p>
<p>{{teilnehmende}}</p>
<p>{{positionen}}</p>
<p>You will find the current booking confirmation attached. Your booking: {{link}}</p>
<p>Kind regards<br>{{absender}}</p>`,
  },
  booking_confirmed: {
    subject: 'Your booking {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>thank you for your booking. We hereby confirm your participation:</p>
<p><b>{{veranstaltung}}</b><br>{{termin}}<br>{{ort}}</p>
<p>{{zeiten}}</p>
<p>{{teilnehmende}}</p>
<p>{{positionen}}</p>
<p>{{zahlung}}</p>
<p>You will also find the booking confirmation attached. You can view your booking at any time here: {{link}}</p>
<p>We look forward to seeing you!</p>
<p>Kind regards<br>{{absender}}</p>`,
  },
  event_request_received: {
    subject: 'Your request {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>thank you for your request for <b>{{veranstaltung}}</b> for {{anzahl}} person(s). We will get back to you with a suggested date. Your place is only fixed once we confirm.</p>
<p>You can view your request here: {{link}}</p>
<p>Kind regards<br>{{absender}}</p>`,
  },
  booking_received: {
    subject: 'Your booking {{buchungsnummer}} has been received: {{veranstaltung}}',
    body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>thank you for your booking for <b>{{veranstaltung}}</b> on {{termin}}. We have received your booking and reserved the places for you. We will review it and confirm it as soon as possible; your booking is only fixed once we confirm.</p>
<p>{{teilnehmende}}</p>
<p>{{positionen}}</p>
<p>You can view your booking here: {{link}}</p>
<p>Kind regards<br>{{absender}}</p>`,
  },
  booking_declined: {
    subject: 'Your booking {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>unfortunately we cannot confirm your booking for <b>{{veranstaltung}}</b> on {{termin}}. We would be happy to advise you on other dates.</p>
<p>Kind regards<br>{{absender}}</p>`,
  },
  request_received: {
    subject: 'Your request {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>thank you for your request for <b>{{veranstaltung}}</b> on {{termin}}. We will review it and get back to you as soon as possible. Your place is only fixed once we confirm.</p>
<p>{{teilnehmende}}</p>
<p>You can view your request here: {{link}}</p>
<p>Kind regards<br>{{absender}}</p>`,
  },
  waitlisted: {
    subject: 'Waiting list: {{veranstaltung}} ({{buchungsnummer}})',
    body: `<p>Dear {{vorname}} {{nachname}},</p>
<p><b>{{veranstaltung}}</b> on {{termin}} is currently fully booked. You are on the waiting list. We will contact you as soon as a place becomes available.</p>
<p>Your booking: {{link}}</p>
<p>Kind regards<br>{{absender}}</p>`,
  },
  request_confirmed: {
    subject: 'Confirmed: {{veranstaltung}} ({{buchungsnummer}})',
    body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>good news: we are pleased to confirm your participation in <b>{{veranstaltung}}</b>.</p>
<p>{{termin}}<br>{{ort}}</p>
<p>{{zeiten}}</p>
<p>{{teilnehmende}}</p>
<p>{{positionen}}</p>
<p>{{zahlung}}</p>
<p>You will also find the confirmation attached. Your booking: {{link}}</p>
<p>Kind regards<br>{{absender}}</p>`,
  },
  request_declined: {
    subject: 'Your request {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>unfortunately we cannot confirm your request for <b>{{veranstaltung}}</b> on {{termin}}. We would be happy to advise you on other dates.</p>
<p>Kind regards<br>{{absender}}</p>`,
  },
  occurrence_cancelled: {
    subject: 'Event cancelled: {{veranstaltung}}, {{termin}}',
    body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>unfortunately we have to cancel <b>{{veranstaltung}}</b> on {{termin}}. We have therefore cancelled your booking or request {{buchungsnummer}}; you do not need to do anything.</p>
<p>{{erstattung}}</p>
<p>We apologise for the inconvenience and are happy to advise you on other dates.</p>
<p>Kind regards<br>{{absender}}</p>`,
  },
  booking_cancelled: {
    subject: 'Cancellation {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>your booking {{buchungsnummer}} for <b>{{veranstaltung}}</b> on {{termin}} has been cancelled.</p>
<p>Kind regards<br>{{absender}}</p>`,
  },
  proof_rejected: {
    subject: 'Please resubmit your proof for {{veranstaltung}}',
    body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>unfortunately we could not accept the proof “{{nachweis}}” for {{person}}:</p>
<p><i>{{grund}}</i></p>
<p>Please submit it again using this link: {{link}}</p>
<p>Kind regards<br>{{absender}}</p>`,
  },
  proof_reminder: {
    subject: 'Reminder: proofs for {{veranstaltung}}',
    body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>for your booking for <b>{{veranstaltung}}</b> on {{termin}} we are still missing these proofs:</p>
<p>{{nachweise}}</p>
<p>Please submit them using this link: {{link}}</p>
<p>Kind regards<br>{{absender}}</p>`,
  },
  invoice: {
    subject: 'Invoice {{rechnungsnummer}}: {{veranstaltung}}',
    body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>please find attached invoice {{rechnungsnummer}} for your booking {{buchungsnummer}} for <b>{{veranstaltung}}</b> on {{termin}}.</p>
<p>{{zahlungsinfo}}</p>
<p>Kind regards<br>{{absender}}</p>`,
  },
  invoice_cancellation: {
    subject: 'Credit note {{rechnungsnummer}}: {{veranstaltung}}',
    body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>please find attached credit note {{rechnungsnummer}} for your booking {{buchungsnummer}} for <b>{{veranstaltung}}</b>.</p>
<p>{{zahlungsinfo}}</p>
<p>Kind regards<br>{{absender}}</p>`,
  },
  payment_expired: {
    subject: 'Your reservation {{buchungsnummer}} has expired',
    body: `<p>Dear {{vorname}} {{nachname}},</p>
<p>we have not received payment for your booking {{buchungsnummer}} for <b>{{veranstaltung}}</b> on {{termin}}. We have therefore released the reserved places.</p>
<p>Would you still like to take part? You can still pay using this link. If enough places are available, your booking will then be confirmed: {{link}}</p>
<p>Kind regards<br>{{absender}}</p>`,
  },
};

const it = {
  participant_ticket: {
    subject: 'Il suo biglietto: {{veranstaltung}}, {{termin}}',
    body: `<p>Gentile {{teilnehmer_vorname}} {{teilnehmer_nachname}},</p>
<p>{{vorname}} {{nachname}} {{firma}} l’ha iscritta. La sua partecipazione è confermata:</p>
<p><b>{{veranstaltung}}</b><br>{{termin}}<br>{{ort}}</p>
<p>{{zeiten}}</p>
<p>Mostri questo codice QR al check-in (stampato o sul cellulare):</p>
<p>{{ticket}}</p>
<p>La aspettiamo!</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
  },
  booking_changed: {
    subject: 'Modifica della sua prenotazione {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>la sua prenotazione {{buchungsnummer}} per <b>{{veranstaltung}}</b> del {{termin}} è stata modificata:</p>
<p>{{aenderung}}</p>
<p>{{teilnehmende}}</p>
<p>{{positionen}}</p>
<p>In allegato trova la conferma di prenotazione aggiornata. La sua prenotazione: {{link}}</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
  },
  booking_confirmed: {
    subject: 'La tua prenotazione {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>grazie per la prenotazione. Con la presente confermiamo la tua partecipazione:</p>
<p><b>{{veranstaltung}}</b><br>{{termin}}<br>{{ort}}</p>
<p>{{zeiten}}</p>
<p>{{teilnehmende}}</p>
<p>{{positionen}}</p>
<p>{{zahlung}}</p>
<p>In allegato trovi anche la conferma di prenotazione. Puoi visualizzare la prenotazione in qualsiasi momento qui: {{link}}</p>
<p>Ti aspettiamo!</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
  },
  event_request_received: {
    subject: 'La tua richiesta {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>grazie per la richiesta per <b>{{veranstaltung}}</b> per {{anzahl}} persona/e. Ti contatteremo con una proposta di data. Il posto è garantito solo con la nostra conferma.</p>
<p>Puoi visualizzare la richiesta qui: {{link}}</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
  },
  booking_received: {
    subject: 'La tua prenotazione {{buchungsnummer}} è stata ricevuta: {{veranstaltung}}',
    body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>grazie per la tua prenotazione per <b>{{veranstaltung}}</b> del {{termin}}. Abbiamo ricevuto la tua prenotazione e riservato i posti per te. La verificheremo e la confermeremo al più presto; la prenotazione è definitiva solo con la nostra conferma.</p>
<p>{{teilnehmende}}</p>
<p>{{positionen}}</p>
<p>Puoi vedere la tua prenotazione qui: {{link}}</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
  },
  booking_declined: {
    subject: 'La tua prenotazione {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>purtroppo non possiamo confermare la tua prenotazione per <b>{{veranstaltung}}</b> del {{termin}}. Saremo lieti di consigliarti altre date.</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
  },
  request_received: {
    subject: 'La tua richiesta {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>grazie per la richiesta per <b>{{veranstaltung}}</b> del {{termin}}. La esamineremo e ti contatteremo il prima possibile. Il posto è garantito solo con la nostra conferma.</p>
<p>{{teilnehmende}}</p>
<p>Puoi visualizzare la richiesta qui: {{link}}</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
  },
  waitlisted: {
    subject: "Lista d'attesa: {{veranstaltung}} ({{buchungsnummer}})",
    body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p><b>{{veranstaltung}}</b> del {{termin}} è attualmente al completo. Sei in lista d'attesa. Ti contatteremo non appena si libera un posto.</p>
<p>La tua prenotazione: {{link}}</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
  },
  request_confirmed: {
    subject: 'Confermato: {{veranstaltung}} ({{buchungsnummer}})',
    body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>buone notizie: confermiamo la tua partecipazione a <b>{{veranstaltung}}</b>.</p>
<p>{{termin}}<br>{{ort}}</p>
<p>{{zeiten}}</p>
<p>{{teilnehmende}}</p>
<p>{{positionen}}</p>
<p>{{zahlung}}</p>
<p>In allegato trovi anche la conferma. La tua prenotazione: {{link}}</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
  },
  request_declined: {
    subject: 'La tua richiesta {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>purtroppo non possiamo confermare la tua richiesta per <b>{{veranstaltung}}</b> del {{termin}}. Saremo lieti di consigliarti altre date.</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
  },
  occurrence_cancelled: {
    subject: 'Data annullata: {{veranstaltung}}, {{termin}}',
    body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>purtroppo dobbiamo annullare <b>{{veranstaltung}}</b> del {{termin}}. Abbiamo quindi annullato la tua prenotazione o richiesta {{buchungsnummer}}; non devi fare altro.</p>
<p>{{erstattung}}</p>
<p>Ci scusiamo per il disagio e siamo a disposizione per consigliarti altre date.</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
  },
  booking_cancelled: {
    subject: 'Annullamento {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>la tua prenotazione {{buchungsnummer}} per <b>{{veranstaltung}}</b> del {{termin}} è stata annullata.</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
  },
  proof_rejected: {
    subject: 'Ripresenta il documento per {{veranstaltung}}',
    body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>purtroppo non abbiamo potuto accettare il documento «{{nachweis}}» per {{person}}:</p>
<p><i>{{grund}}</i></p>
<p>Ripresentalo tramite questo link: {{link}}</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
  },
  proof_reminder: {
    subject: 'Promemoria: documenti per {{veranstaltung}}',
    body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>per la tua prenotazione per <b>{{veranstaltung}}</b> del {{termin}} mancano ancora questi documenti:</p>
<p>{{nachweise}}</p>
<p>Presentali tramite questo link: {{link}}</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
  },
  invoice: {
    subject: 'Fattura {{rechnungsnummer}}: {{veranstaltung}}',
    body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>in allegato trovi la fattura {{rechnungsnummer}} relativa alla prenotazione {{buchungsnummer}} per <b>{{veranstaltung}}</b> del {{termin}}.</p>
<p>{{zahlungsinfo}}</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
  },
  invoice_cancellation: {
    subject: 'Nota di credito {{rechnungsnummer}}: {{veranstaltung}}',
    body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>in allegato trovi la nota di credito {{rechnungsnummer}} relativa alla prenotazione {{buchungsnummer}} per <b>{{veranstaltung}}</b>.</p>
<p>{{zahlungsinfo}}</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
  },
  payment_expired: {
    subject: 'La tua prenotazione {{buchungsnummer}} è scaduta',
    body: `<p>Gentile {{vorname}} {{nachname}},</p>
<p>non abbiamo ricevuto il pagamento per la prenotazione {{buchungsnummer}} per <b>{{veranstaltung}}</b> del {{termin}}. Abbiamo quindi liberato i posti riservati.</p>
<p>Vuoi partecipare comunque? Puoi ancora pagare tramite questo link. Se ci sono abbastanza posti liberi, la prenotazione sarà confermata: {{link}}</p>
<p>Cordiali saluti<br>{{absender}}</p>`,
  },
};

const es = {
  participant_ticket: {
    subject: 'Su entrada: {{veranstaltung}}, {{termin}}',
    body: `<p>Estimado/a {{teilnehmer_vorname}} {{teilnehmer_nachname}}:</p>
<p>{{vorname}} {{nachname}} {{firma}} le ha inscrito. Su participación está confirmada:</p>
<p><b>{{veranstaltung}}</b><br>{{termin}}<br>{{ort}}</p>
<p>{{zeiten}}</p>
<p>Muestre este código QR en el check-in (impreso o en el móvil):</p>
<p>{{ticket}}</p>
<p>¡Le esperamos!</p>
<p>Atentamente<br>{{absender}}</p>`,
  },
  booking_changed: {
    subject: 'Cambio en su reserva {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>su reserva {{buchungsnummer}} para <b>{{veranstaltung}}</b> el {{termin}} ha sido modificada:</p>
<p>{{aenderung}}</p>
<p>{{teilnehmende}}</p>
<p>{{positionen}}</p>
<p>Encontrará la confirmación de reserva actualizada en el archivo adjunto. Su reserva: {{link}}</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
  },
  booking_confirmed: {
    subject: 'Su reserva {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>muchas gracias por su reserva. Por la presente confirmamos su participación:</p>
<p><b>{{veranstaltung}}</b><br>{{termin}}<br>{{ort}}</p>
<p>{{zeiten}}</p>
<p>{{teilnehmende}}</p>
<p>{{positionen}}</p>
<p>{{zahlung}}</p>
<p>También encontrará la confirmación de reserva en el archivo adjunto. Puede consultar su reserva en cualquier momento aquí: {{link}}</p>
<p>¡Le esperamos!</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
  },
  event_request_received: {
    subject: 'Su solicitud {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>muchas gracias por su solicitud para <b>{{veranstaltung}}</b> para {{anzahl}} persona(s). Nos pondremos en contacto con una propuesta de fecha. La plaza solo queda fijada con nuestra confirmación.</p>
<p>Puede consultar su solicitud aquí: {{link}}</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
  },
  booking_received: {
    subject: 'Hemos recibido su reserva {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>gracias por su reserva para <b>{{veranstaltung}}</b> el {{termin}}. Hemos recibido su reserva y le hemos reservado las plazas. La revisaremos y la confirmaremos lo antes posible; la reserva solo es definitiva con nuestra confirmación.</p>
<p>{{teilnehmende}}</p>
<p>{{positionen}}</p>
<p>Puede ver su reserva aquí: {{link}}</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
  },
  booking_declined: {
    subject: 'Su reserva {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>lamentablemente no podemos confirmar su reserva para <b>{{veranstaltung}}</b> el {{termin}}. Con gusto le asesoraremos sobre otras fechas.</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
  },
  request_received: {
    subject: 'Su solicitud {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>muchas gracias por su solicitud para <b>{{veranstaltung}}</b> el {{termin}}. La revisaremos y nos pondremos en contacto lo antes posible. La plaza solo queda fijada con nuestra confirmación.</p>
<p>{{teilnehmende}}</p>
<p>Puede consultar su solicitud aquí: {{link}}</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
  },
  waitlisted: {
    subject: 'Lista de espera: {{veranstaltung}} ({{buchungsnummer}})',
    body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p><b>{{veranstaltung}}</b> el {{termin}} está completo en este momento. Está en la lista de espera. Le avisaremos en cuanto quede una plaza libre.</p>
<p>Su reserva: {{link}}</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
  },
  request_confirmed: {
    subject: 'Confirmado: {{veranstaltung}} ({{buchungsnummer}})',
    body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>buenas noticias: confirmamos su participación en <b>{{veranstaltung}}</b>.</p>
<p>{{termin}}<br>{{ort}}</p>
<p>{{zeiten}}</p>
<p>{{teilnehmende}}</p>
<p>{{positionen}}</p>
<p>{{zahlung}}</p>
<p>También encontrará la confirmación en el archivo adjunto. Su reserva: {{link}}</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
  },
  request_declined: {
    subject: 'Su solicitud {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>lamentablemente no podemos confirmar su solicitud para <b>{{veranstaltung}}</b> el {{termin}}. Con gusto le asesoraremos sobre otras fechas.</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
  },
  occurrence_cancelled: {
    subject: 'Fecha cancelada: {{veranstaltung}}, {{termin}}',
    body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>lamentablemente tenemos que cancelar <b>{{veranstaltung}}</b> el {{termin}}. Por ello hemos cancelado su reserva o solicitud {{buchungsnummer}}; no tiene que hacer nada más.</p>
<p>{{erstattung}}</p>
<p>Disculpe las molestias. Con gusto le asesoramos sobre otras fechas.</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
  },
  booking_cancelled: {
    subject: 'Cancelación {{buchungsnummer}}: {{veranstaltung}}',
    body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>su reserva {{buchungsnummer}} para <b>{{veranstaltung}}</b> el {{termin}} ha sido cancelada.</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
  },
  proof_rejected: {
    subject: 'Vuelva a presentar el justificante para {{veranstaltung}}',
    body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>lamentablemente no hemos podido aceptar el justificante «{{nachweis}}» de {{person}}:</p>
<p><i>{{grund}}</i></p>
<p>Vuelva a presentarlo mediante este enlace: {{link}}</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
  },
  proof_reminder: {
    subject: 'Recordatorio: justificantes para {{veranstaltung}}',
    body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>para su reserva de <b>{{veranstaltung}}</b> el {{termin}} todavía nos faltan estos justificantes:</p>
<p>{{nachweise}}</p>
<p>Preséntelos mediante este enlace: {{link}}</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
  },
  invoice: {
    subject: 'Factura {{rechnungsnummer}}: {{veranstaltung}}',
    body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>adjuntamos la factura {{rechnungsnummer}} de su reserva {{buchungsnummer}} para <b>{{veranstaltung}}</b> el {{termin}}.</p>
<p>{{zahlungsinfo}}</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
  },
  invoice_cancellation: {
    subject: 'Factura rectificativa {{rechnungsnummer}}: {{veranstaltung}}',
    body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>adjuntamos la factura rectificativa {{rechnungsnummer}} de su reserva {{buchungsnummer}} para <b>{{veranstaltung}}</b>.</p>
<p>{{zahlungsinfo}}</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
  },
  payment_expired: {
    subject: 'Su reserva {{buchungsnummer}} ha caducado',
    body: `<p>Estimado/a {{vorname}} {{nachname}}:</p>
<p>no hemos recibido el pago de su reserva {{buchungsnummer}} para <b>{{veranstaltung}}</b> el {{termin}}. Por ello hemos liberado las plazas reservadas.</p>
<p>¿Desea participar de todos modos? Todavía puede pagar mediante este enlace. Si quedan plazas suficientes, su reserva quedará confirmada: {{link}}</p>
<p>Un cordial saludo<br>{{absender}}</p>`,
  },
};

module.exports = { en, it, es };
