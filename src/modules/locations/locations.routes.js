const express = require('express');
const countries = require('../../lib/countries');
const config = require('../../config');
const repo = require('./locations.repository');
const service = require('./locations.service');
const { asyncHandler, ValidationError, HttpError } = require('../../lib/errors');
const { richText } = require('../../lib/richtext');

const NOTICES = {
  created: 'Ort angelegt.',
  saved: 'Änderungen gespeichert.',
  deleted: 'Ort gelöscht.',
  typecreated: 'Ortsart angelegt.',
  typesaved: 'Ortsart gespeichert.',
  typedeleted: 'Ortsart gelöscht.',
};

const admin = express.Router();

/* ---------- Ortsarten (vor /:id, sonst wäre „types“ eine Ort-ID) ---------- */

admin.get('/types', asyncHandler(async (req, res) => {
  res.render('locations/admin/types', {
    title: 'Ortsarten', types: await repo.listTypes(), notice: NOTICES[req.query.notice] || null,
  });
}));

function renderType(res, { type = null, form = {}, errors = {}, status = 200, notice = null }) {
  res.status(status).render('locations/admin/type-form', { title: type ? type.label : 'Neue Ortsart', type, form, errors, notice });
}

admin.get('/types/new', (req, res) => renderType(res, {}));

admin.post('/types', asyncHandler(async (req, res) => {
  try {
    const id = await service.createType(req.body);
    res.redirect(`/admin/locations/types/${id}?notice=typecreated`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    renderType(res, { form: req.body, errors: err.errors, status: 422 });
  }
}));

admin.get('/types/:id', asyncHandler(async (req, res) => {
  const type = await service.getTypeOr404(req.params.id);
  renderType(res, { type, form: service.typeToForm(type), notice: NOTICES[req.query.notice] || null });
}));

admin.post('/types/:id', asyncHandler(async (req, res) => {
  try {
    await service.updateType(req.params.id, req.body);
    res.redirect(`/admin/locations/types/${req.params.id}?notice=typesaved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const type = await service.getTypeOr404(req.params.id);
    renderType(res, { type, form: { ...req.body, type_key: type.type_key }, errors: err.errors, status: 422 });
  }
}));

admin.post('/types/:id/delete', asyncHandler(async (req, res) => {
  try {
    await service.deleteType(req.params.id);
    res.redirect('/admin/locations/types?notice=typedeleted');
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const type = await service.getTypeOr404(req.params.id);
    renderType(res, { type, form: service.typeToForm(type), errors: err.errors, status: 422 });
  }
}));

/* ---------- Orte ---------- */

const ROOT = 'root'; // oberste Ebene im Auswahlfeld „Verschieben nach“

/** Meldung nach dem Verschieben, mit Rückweg, wenn alle vom selben Ort kamen */
function movedNotice(query, byId) {
  if (query.moved === undefined) return null;
  const nodes = String(query.moved).split(',').map((id) => byId.get(id)).filter(Boolean);
  if (!nodes.length) return { text: 'Nichts verschoben: Die Orte liegen schon dort.' };
  const parent = nodes[0].parent_id ? byId.get(nodes[0].parent_id) : null;
  const back = query.from === ROOT || byId.has(query.from) ? query.from : null;
  return {
    text: `${nodes.length === 1 ? `„${nodes[0].name}“` : `${nodes.length} Orte`} verschoben: jetzt ${parent ? `unter „${parent.name}“` : 'auf oberster Ebene'}.`,
    undo: back ? { ids: nodes.map((n) => n.id), parent: back } : null,
  };
}

async function renderTree(req, res, { showInactive, error = null, selected = [], status = 200 }) {
  const { flat, byId } = await service.loadTree();
  const trs = await service.tr.allFor(flat.map((n) => n.id));
  res.status(status).render('locations/admin/tree', {
    title: 'Orte',
    locations: flat.filter((n) => showInactive || n.is_active).map((n) => Object.assign(n, { langs: service.tr.status(n, trs[n.id]) })),
    inactiveCount: flat.filter((n) => !n.is_active).length,
    showInactive,
    notice: NOTICES[req.query.notice] || null,
    moved: movedNotice(req.query, byId), error, selected,
    targets: flat.filter((n) => n.is_active && !n.is_online).map((n) => ({ value: n.id, label: `${'\u2003'.repeat(n.depth)}${n.name} (${n.type_label})` })),
  });
}

admin.get('/', asyncHandler((req, res) => renderTree(req, res, { showInactive: req.query.inactive === '1' })));

/** Orte verschieben (Ziehen in der Liste oder Auswahlfeld). ids: ein Wert oder mehrere */
admin.post('/move', asyncHandler(async (req, res) => {
  const ids = [].concat(req.body.ids || []).map(String);
  const showInactive = req.body.inactive === '1';
  try {
    if (!req.body.parent) throw new ValidationError({ move: 'Bitte wählen, wohin die Orte verschoben werden.' });
    const { moved, from } = await service.move(ids, req.body.parent === ROOT ? null : String(req.body.parent), req.user);
    const q = new URLSearchParams({ moved: moved.slice(0, 100).join(',') });
    if (from !== undefined && moved.length <= 100) q.set('from', from || ROOT);
    if (showInactive) q.set('inactive', '1');
    res.redirect(303, `/admin/locations?${q}`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderTree(req, res, { showInactive, error: err.errors.move, selected: ids, status: 422 });
  }
}));

/** Formular für neuen oder bestehenden Ort. */
async function renderForm(req, res, { node = null, tree = null, form, errors = {}, status = 200 }) {
  tree = tree || (await service.loadTree());
  const types = (await repo.listTypes()).filter((t) => t.is_active || (node && node.type_id === t.id));
  const excluded = node ? new Set([node.id, ...service.descendantIds(node)]) : new Set();
  const currentParent = form.parent_id || (node && node.parent_id) || '';
  const parentOptions = tree.flat
    // Nicht wählbare Orte nur zeigen, wenn sie gerade eingetragen sind (z. B. nach einem Fehler)
    .filter((n) => n.id === currentParent || (!excluded.has(n.id) && n.is_active && !n.is_online))
    .map((n) => ({ value: n.id, label: `${' '.repeat(n.depth)}${n.name} (${n.type_label})` }));
  // Was bei leeren Feldern geerbt würde: vom gewählten übergeordneten Ort, sonst Vorgabe der Instanz
  const parent = currentParent ? tree.byId.get(currentParent) : null;
  const inherit = parent ? parent.effective : null;
  res.status(status).render('locations/admin/form', {
    title: node ? node.name : 'Neuer Ort',
    node, form, errors, types, parentOptions, inherit, parentName: parent ? parent.name : null,
    instanceTimezone: config.timezone,
    sections: await service.extensions.formSections(node, status === 200 ? null : form),
    trForm: service.tr.form(node ? await service.tr.of(node.id) : null, status === 200 ? null : req.body),
    countryOptions: countries.options(config.booking.topCountries),
    notice: NOTICES[req.query.notice] || null,
  });
}

/** Eingaben nach einem Fehler zurück ins Formular; Editor-HTML nur bereinigt. */
const echo = (body) => ({ ...body, directions: richText(body.directions) || '' });

admin.get('/new', asyncHandler((req, res) =>
  renderForm(req, res, { form: { parent_id: req.query.parent || '' } })));

admin.post('/', asyncHandler(async (req, res) => {
  try {
    const id = await service.create(req.body, req.user);
    res.redirect(`/admin/locations/${id}?notice=created`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    await renderForm(req, res, { form: echo(req.body), errors: err.errors, status: 422 });
  }
}));

admin.get('/:id', asyncHandler(async (req, res) => {
  const { node, tree } = await service.getOr404(req.params.id);
  await renderForm(req, res, { node, tree, form: service.toForm(node) });
}));

admin.post('/:id', asyncHandler(async (req, res) => {
  try {
    await service.update(req.params.id, req.body, req.user);
    res.redirect(`/admin/locations/${req.params.id}?notice=saved`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const { node, tree } = await service.getOr404(req.params.id);
    await renderForm(req, res, { node, tree, form: echo(req.body), errors: err.errors, status: 422 });
  }
}));

admin.post('/:id/delete', asyncHandler(async (req, res) => {
  try {
    await service.remove(req.params.id);
    res.redirect('/admin/locations?notice=deleted');
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const { node, tree } = await service.getOr404(req.params.id);
    await renderForm(req, res, { node, tree, form: service.toForm(node), errors: err.errors, status: 422 });
  }
}));

/* ---------- JSON-API (nur aktive Orte) ---------- */

const api = express.Router();

/** Aktiv heißt: der Ort und alle darüber sind aktiv. */
const visible = (n) => n.is_active && n.ancestors.every((a) => a.is_active);

api.get('/', asyncHandler(async (req, res) => {
  const list = (await service.loadTree(req.lang)).flat.filter(visible);
  const ext = await service.extensions.output(list.map((n) => n.id), { publicOnly: true, lang: req.lang });
  res.json({ data: list.map((n) => service.toApi(n, ext[n.id])) });
}));

api.get('/:id', asyncHandler(async (req, res) => {
  const node = (await service.loadTree(req.lang)).byId.get(req.params.id);
  if (!node || !visible(node)) throw new HttpError(404, 'not_found');
  const ext = (await service.extensions.output([node.id], { publicOnly: true, lang: req.lang }))[node.id];
  res.json({ data: { ...service.toApi(node, ext), children: node.children.filter(visible).map((c) => c.id) } });
}));

module.exports = { admin, api };
