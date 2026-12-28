const multer = require('multer');
const config = require('../config');

const upload = multer({ storage: multer.memoryStorage(), defParamCharset: 'utf8', limits: { fileSize: config.maxUploadBytes, files: 1 } });

/** Eine Datei im Speicher annehmen (req.file). Fehler landen als Text in req.uploadError, damit die Route das Formular wieder zeigen kann. */
const single = (field) => (req, res, next) => upload.single(field)(req, res, (err) => {
  if (err) req.uploadError = err.code === 'LIMIT_FILE_SIZE' ? `Die Datei ist größer als ${Math.round(config.maxUploadBytes / 1024 / 1024)} MB.` : 'Der Upload ist fehlgeschlagen.';
  req.body = req.body || {};
  next();
});

module.exports = { single };
