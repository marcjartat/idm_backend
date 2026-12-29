const express = require('express');
const { asyncHandler, HttpError, ValidationError } = require('../../lib/errors');
const { actions } = require('./addons.manage');

/**
 * Aktionen zu den Zusätzen einer Position, eingehängt unter deren Seite in der Verwaltung: router.use('/:id/addons', addonRoutes(render, url)).
 * Die Rechte ergeben sich aus dem Pfad. render(req, res, { errors, status }): Seite mit Fehlermeldung, url(id): Seite
 */
module.exports = (render, url) => {
  const r = express.Router({ mergeParams: true });
  r.post(['/:action', '/:addonId/:action'], asyncHandler(async (req, res) => {
    const fn = Object.prototype.hasOwnProperty.call(actions, req.params.action) ? actions[req.params.action] : null;
    if (!fn || (req.params.action !== 'add') !== !!req.params.addonId) throw new HttpError(404, 'Diese Seite gibt es nicht.');
    try {
      await fn(req.params.id, req.params.addonId, req.body, req.user);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      return render(req, res, { errors: err.errors, status: 422 });
    }
    res.redirect(303, `${url(req.params.id)}?notice=addons#zusaetze`);
  }));
  return r;
};
