const path = require('path');
const express = require('express');
const modules = require('../../lib/modules');
const { asyncHandler, ValidationError } = require('../../lib/errors');

// Kernmodul: Verwaltung der Instanz. Vorerst nur das Ein- und Ausschalten optionaler Module.
const router = express.Router();

function render(res, { notice = null, error = null, status = 200 } = {}) {
  const all = modules.list();
  res.status(status).render('system/modules', {
    title: 'Module',
    core: all.filter((m) => !m.optional),
    optional: all.filter((m) => m.optional),
    labels: Object.fromEntries(all.map((m) => [m.name, m.label])),
    notice,
    error,
  });
}

router.get('/', (req, res) => {
  const notice = { on: 'Modul eingeschaltet.', off: 'Modul ausgeschaltet. Gespeicherte Daten bleiben erhalten.' }[req.query.notice];
  render(res, { notice: notice || null });
});

router.post('/:name', asyncHandler(async (req, res) => {
  const enabled = req.body.enabled === '1';
  try {
    await modules.setEnabled(req.params.name, enabled, req.user.id);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return render(res, { error: err.errors.module, status: 422 });
  }
  res.redirect(`/admin/modules?notice=${enabled ? 'on' : 'off'}`);
}));

module.exports = {
  name: 'system',
  label: 'System',
  description: 'Verwaltung dieser Instanz, z. B. welche Module aktiv sind.',
  viewsDir: path.join(__dirname, 'views'),
  register(app) {
    app.use('/admin/modules', router);
    app.locals.nav.push({ href: '/admin/modules', label: 'Module', order: 70 });
  },
};
