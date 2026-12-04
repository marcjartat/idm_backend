const db = require('../../db/pool');
const { asyncHandler } = require('../../lib/errors');

// Platzhalter, bis es eine Anmeldung gibt: Alle Aktionen laufen als dieser Benutzer.
const DEMO_USER_ID = '00000000-0000-4000-8000-000000000001';

async function findActiveById(id) {
  const [rows] = await db.query('SELECT id, name, email FROM users WHERE id = ? AND is_active = 1', [id]);
  return rows[0] || null;
}

const currentUser = asyncHandler(async (req, res, next) => {
  req.user = await findActiveById(DEMO_USER_ID);
  res.locals.currentUser = req.user;
  next();
});

module.exports = {
  name: 'users',
  label: 'Benutzer:innen',
  description: 'Wer etwas angelegt oder geändert hat. Vorerst nur der Demo-Benutzer.',
  register(app) {
    app.use(currentUser);
  },
  findActiveById,
};
