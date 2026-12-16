const path = require('path');
const routes = require('./codes.routes');

// Kernmodul: Codes mit hinterlegter Aktion (lib/codes.js). Ein QR-Code führt auf /c/<token>:
// - Angemeldet mit dem Recht der Aktion: Angaben zum Code, Prüfung und Auslösen (automatisch oder per Knopf),
//   jedes Ergebnis landet im Protokoll.
// - Sonst: nur, wofür der Code gilt (ohne Personendaten), und ein Link zum Anmelden.
// - /c/<token>/qr.svg und qr.png: der QR-Code als Bild (für Seiten der Buchenden und eigene Frontends).
// Welche Aktionen es gibt, melden die Module selbst an (z. B. checkin).
module.exports = {
  name: 'codes',
  label: 'Codes (QR)',
  description: 'QR-Codes mit hinterlegter Aktion (z. B. Check-in), Scan-Seite und Protokoll. Die Aktionen bringen die Module mit.',
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    app.use('/c', routes.pub);
  },
};
