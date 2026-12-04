class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Fehler in Eingaben; errors ist ein Objekt { feldname: meldung }. */
class ValidationError extends Error {
  constructor(errors) {
    super('Bitte prüfen Sie die Eingaben.');
    this.status = 422;
    this.errors = errors;
  }
}

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = { HttpError, ValidationError, asyncHandler };
