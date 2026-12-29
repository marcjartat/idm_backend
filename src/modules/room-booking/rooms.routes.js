// Verwaltung der Raumbuchung (/admin/rooms): Freigaben, Kombinationen, Belegung, Sperren, laute Nachbarn
const express = require('express');
const service = require('./rooms.service');
const occupancy = require('./occupancy.service');
const rules = require('./rules');
const addons = require('../orders/addons');
const { levelsOf } = require('./room-addons');
const { withTransaction } = require('../../db/pool');
const prices = require('./prices');
const locations = require('../locations/locations.service');
const { asyncHandler, HttpError, ValidationError } = require('../../lib/errors');

const NOTICES = { rules: 'Art zu buchen gespeichert.', addons: 'Zusätze gespeichert.', prices: 'Preise gespeichert.', released: 'Freigaben gespeichert.', created: 'Kombination angelegt.', saved: 'Änderungen gespeichert.', deleted: 'Kombination gelöscht. Die Räume sind noch da.',
  blocked: 'Räume gesperrt.', block_saved: 'Sperre gespeichert.', unblocked: 'Sperre aufgehoben.', noise: 'Gespeichert.' };
const BASE = '/admin/rooms/combinations';

const admin = express.Router();

async function renderList(req, res, { errors = {}, form = {}, status = 200 } = {}) {
  const [rooms, combinations, noise] = await Promise.all([service.overview(), service.combinations(), occupancy.noiseList()]);
  const trs = await service.tr.allFor(combinations.map((c) => c.id));
  res.status(status).render('room-booking/list', {
    title: 'Buchbare Räume', rooms, noise, errors, form, pricesOn: prices.isEnabled(), notice: NOTICES[req.query.notice] || null,
    combinations: combinations.map((c) => ({ ...c, langs: service.tr.status(c, trs[c.id]) })),
  });
}
admin.get('/', asyncHandler((req, res) => renderList(req, res)));

admin.post('/', asyncHandler(async (req, res) => {
  await service.setBookable(req.body, req.user);
  res.redirect(303, '/admin/rooms?notice=released');
}));

async function renderForm(req, res, { item = null, form, errors = {}, status = 200 }) {
  res.status(status).render('room-booking/form', {
    title: item ? item.name : 'Neue Kombination', item, form, pricesOn: prices.isEnabled(), errors, notice: NOTICES[req.query.notice] || null,
    rooms: await service.choices(form.rooms),
    trForm: service.tr.form(item ? await service.tr.of(item.id) : null, form.tr_present === '1' ? form : null),
  });
}

// ?rooms=id,id: Auswahl aus dem Raumplan
admin.get('/combinations/new', asyncHandler((req, res) => renderForm(req, res, { form: { rooms: String(req.query.rooms || '').split(',').filter(Boolean) } })));

admin.post('/combinations', asyncHandler(async (req, res) => {
  try {
    res.redirect(303, `${BASE}/${await service.create(req.body, req.user)}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(req, res, { form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.get('/combinations/:id', asyncHandler(async (req, res) => {
  const item = await service.getOr404(req.params.id);
  await renderForm(req, res, { item, form: service.toForm(item) });
}));

admin.post('/combinations/:id', asyncHandler(async (req, res) => {
  try {
    await service.update(req.params.id, req.body, req.user);
    res.redirect(303, `${BASE}/${req.params.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(req, res, { item: await service.getOr404(req.params.id), form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.post('/combinations/:id/delete', asyncHandler(async (req, res) => {
  try {
    await service.remove(req.params.id);
    res.redirect(303, '/admin/rooms?notice=deleted');
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const item = await service.getOr404(req.params.id);
    await renderForm(req, res, { item, form: service.toForm(item), errors: err.errors, status: 422 });
  }
}));

/* ---------- Art zu buchen ---------- */

/** Ort oder Kombination samt dem, was hier eingestellt ist und was sonst gälte */
async function rulePlace(id) {
  const [{ byId }, set] = await Promise.all([locations.loadTree(), rules.load()]);
  const n = byId.get(id);
  if (n && !n.is_online) return { ref: { location_id: id }, name: n.name, path: n.ancestors.map((a) => a.name), inner: n.children.length > 0, levels: levelsOf([n]).slice(1), own: set.own(id), above: set.aboveLocation(n) };
  const c = await service.getOr404(id);
  const nodes = c.rooms.map((r) => byId.get(r.id)).filter(Boolean);
  return { levels: levelsOf(nodes, id).slice(1), ref: { combination_id: id }, name: c.name, path: [], inner: false, combination: true, own: set.own(id), above: set.aboveCombination(c.rooms) };
}

async function renderRules(req, res, { form = null, errors = {}, status = 200 } = {}) {
  const place = await rulePlace(req.params.id);
  res.status(status).render('room-booking/rules', {
    title: `Art zu buchen: ${place.name}`, notice: NOTICES[req.query.notice] || null, id: req.params.id, place, f: form || rules.toForm(place.own), errors, above: rules.words(place.above), from: place.above.from,
    modes: rules.MODES, payments: rules.PAYMENTS, dayNames: rules.DAYS, onlineReady: rules.usablePayment('online') === 'online',
  });
}
admin.get('/rules/:id', asyncHandler((req, res) => renderRules(req, res)));
admin.post('/rules/:id', asyncHandler(async (req, res) => {
  const { ref } = await rulePlace(req.params.id);
  try {
    await rules.save(ref, req.body, req.user);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderRules(req, res, { form: { ...req.body, open_days: [].concat(req.body.open_days || []) }, errors: err.errors, status: 422 });
  }
  res.redirect(303, '/admin/rooms?notice=rules');
}));

/* ---------- Preise ---------- */

async function renderPrices(req, res, { body = null, errors = {}, status = 200 } = {}) {
  const place = await rulePlace(req.params.id);
  const set = await prices.load();
  const above = place.ref.location_id ? set.above((await locations.loadTree()).byId.get(req.params.id)) : null;
  res.status(status).render('room-booking/prices', {
    title: `Preise: ${place.name}`, id: req.params.id, place, ext: await prices.form(req.params.id, body), errors,
    above: above && above.mode ? { from: above.from, text: prices.summary(above, 'de') || prices.MODES[above.mode] } : null,
  });
}
const pricesOn = (req, res, next) => (prices.isEnabled() ? next() : next(new HttpError(404, 'Das Modul „Preise“ ist ausgeschaltet.')));
admin.get('/prices/:id', pricesOn, asyncHandler((req, res) => renderPrices(req, res)));
admin.post('/prices/:id', pricesOn, asyncHandler(async (req, res) => {
  const { ref } = await rulePlace(req.params.id);
  try {
    await prices.save(ref, req.body, req.user);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return renderPrices(req, res, { body: req.body, errors: err.errors, status: 422 });
  }
  res.redirect(303, '/admin/rooms?notice=prices');
}));

/* ---------- Zusätze (Modul products) ---------- */

async function renderAddons(req, res, { body = null, errors = {}, status = 200 } = {}) {
  const provider = addons.provider();
  if (!provider) throw new HttpError(404, 'Das Modul „Produkte“ ist ausgeschaltet.');
  const place = await rulePlace(req.params.id);
  const column = Object.keys(place.ref)[0];
  res.status(status).render('room-booking/addons', { title: `Zusätze: ${place.name}`, id: req.params.id, place, errors, view: provider.offersView, ext: await provider.offersForm(column, req.params.id, place.levels, body) });
}
admin.get('/addons/:id', asyncHandler((req, res) => renderAddons(req, res)));
admin.post('/addons/:id', asyncHandler(async (req, res) => {
  const provider = addons.provider();
  if (!provider) return renderAddons(req, res);
  const { ref } = await rulePlace(req.params.id);
  const { values, errors } = await provider.offersRead(req.body);
  if (Object.keys(errors).length) return renderAddons(req, res, { body: req.body, errors, status: 422 });
  if (values) await withTransaction((conn) => provider.offersSave(conn, Object.keys(ref)[0], req.params.id, values));
  res.redirect(303, '/admin/rooms?notice=addons');
}));

/* ---------- Laute Nachbarräume ---------- */

admin.post('/noise', asyncHandler(async (req, res) => {
  try {
    await occupancy.addNoise(req.body);
    res.redirect(303, '/admin/rooms?notice=noise#laut');
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderList(req, res, { errors: err.errors, form: req.body, status: 422 });
  }
}));

admin.post('/noise/delete', asyncHandler(async (req, res) => {
  await occupancy.removeNoise(req.body);
  res.redirect(303, '/admin/rooms?notice=noise#laut');
}));

/* ---------- Belegung und Sperren ---------- */

admin.get('/occupancy', asyncHandler(async (req, res) => {
  res.render('room-booking/occupancy', { title: 'Belegung', o: await occupancy.overview(req.query), notice: NOTICES[req.query.notice] || null });
}));

/** Stand eines Tags für die Farben im Raumplan */
admin.get('/occupancy.json', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await occupancy.dayForPlan(req.query.datum));
}));

async function renderBlock(res, { item = null, form, errors = {}, status = 200 }) {
  res.status(status).render('room-booking/block', { title: item ? `Sperre: ${item.reason}` : 'Räume sperren', item, form, errors, rooms: await service.choices(form.rooms) });
}

admin.get('/occupancy/blocks/new', asyncHandler((req, res) => renderBlock(res, { form: { first_date: String(req.query.datum || ''), rooms: String(req.query.rooms || '').split(',').filter(Boolean) } })));

const saveBlock = (notice) => asyncHandler(async (req, res) => {
  try {
    const id = await occupancy.saveBlock(req.params.id || null, req.body, req.user);
    res.redirect(303, `/admin/rooms/occupancy?datum=${(await occupancy.blockOr404(id)).first_date}&notice=${notice}`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderBlock(res, { item: req.params.id ? await occupancy.blockOr404(req.params.id) : null, form: req.body, errors: err.errors, status: 422 });
  }
});
admin.post('/occupancy/blocks', saveBlock('blocked'));

admin.get('/occupancy/blocks/:id', asyncHandler(async (req, res) => {
  const item = await occupancy.blockOr404(req.params.id);
  await renderBlock(res, { item, form: occupancy.blockForm(item) });
}));
admin.post('/occupancy/blocks/:id', saveBlock('block_saved'));

admin.post('/occupancy/blocks/:id/delete', asyncHandler(async (req, res) => {
  const { first_date: date } = await occupancy.blockOr404(req.params.id);
  await occupancy.removeBlock(req.params.id);
  res.redirect(303, `/admin/rooms/occupancy?datum=${date}&notice=unblocked`);
}));

module.exports = { admin };
