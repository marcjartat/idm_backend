const express = require('express');
const db = require('../db/pool');
const { ValidationError } = require('./errors');

// Verzeichnis aller Module und ihres Ein/Aus-Zustands.
//
// Ein Modul beschreibt sich selbst:
//   name, label, description
//   optional        true = lässt sich ein- und ausschalten; sonst Kernmodul, immer aktiv
//   defaultEnabled  Zustand, solange niemand umgeschaltet hat (Vorgabe: true)
//   requires        Namen anderer Module, die aktiv sein müssen
//
// Ausgeschaltete Module bleiben registriert, ihre Routen antworten aber mit 404, ihre Menüpunkte
// und Erweiterungen fallen weg. Daten bleiben erhalten und sind nach dem Einschalten wieder da.
//
// Der Zustand wird beim Start geladen und im Speicher gehalten. Bei mehreren Prozessen
// gleichzeitig müsste er neu geladen werden (z. B. regelmäßig oder per Nachricht).
const defs = new Map();
const state = new Map();

function define(m) {
  if (defs.has(m.name)) throw new Error(`Modul ${m.name} ist doppelt eingetragen`);
  for (const r of m.requires || [])
    if (!defs.has(r)) throw new Error(`Modul ${m.name} braucht ${r}; ${r} muss davor eingetragen sein`);
  defs.set(m.name, m);
}

function list() {
  return [...defs.values()].map((m) => ({
    name: m.name,
    label: m.label || m.name,
    description: m.description || '',
    optional: !!m.optional,
    requires: m.requires || [],
    enabled: isEnabled(m.name),
  }));
}

function isEnabled(name) {
  const m = defs.get(name);
  if (!m) return false;
  if (!m.optional) return true;
  if (state.has(name)) return state.get(name) && (m.requires || []).every(isEnabled);
  return m.defaultEnabled !== false && (m.requires || []).every(isEnabled);
}

async function load() {
  const [rows] = await db.query('SELECT name, is_enabled FROM modules');
  state.clear();
  for (const r of rows) state.set(r.name, !!r.is_enabled);
  for (const fn of loaders) await fn();
}

// Module, die beim Start eigene Einstellungen in den Speicher laden (nach den Migrationen)
const loaders = [];
const onLoad = (fn) => loaders.push(fn);

async function setEnabled(name, enabled, userId) {
  const m = defs.get(name);
  if (!m) throw new ValidationError({ module: 'Unbekanntes Modul.' });
  if (!m.optional) throw new ValidationError({ module: `${m.label || name} gehört zum Kern und ist immer aktiv.` });
  if (enabled) {
    const off = (m.requires || []).filter((r) => !isEnabled(r)).map((r) => defs.get(r).label || r);
    if (off.length) throw new ValidationError({ module: `Bitte zuerst einschalten: ${off.join(', ')}.` });
  } else {
    const dependents = [...defs.values()].filter((d) => (d.requires || []).includes(name) && isEnabled(d.name));
    if (dependents.length)
      throw new ValidationError({ module: `Bitte zuerst ausschalten: ${dependents.map((d) => d.label || d.name).join(', ')}.` });
  }
  await db.query(
    `INSERT INTO modules (name, is_enabled, updated_by_user_id) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE is_enabled = VALUES(is_enabled), updated_by_user_id = VALUES(updated_by_user_id)`,
    [name, enabled ? 1 : 0, userId]
  );
  state.set(name, !!enabled);
}

/**
 * Router, der die Handler nur bei aktivem Modul ausführt. Sonst wird er übersprungen
 * und die Anfrage endet bei der normalen 404-Seite.
 *   app.use('/admin/fields', modules.gate('custom-fields', routes.admin))
 */
function gate(name, ...handlers) {
  const r = express.Router();
  r.use((req, res, next) => (isEnabled(name) ? next() : next('router')));
  r.use(...handlers);
  return r;
}

/** Die eingetragenen Moduldefinitionen selbst, z. B. um Angebote anderer Module zu finden. */
function all() {
  return [...defs.values()];
}

module.exports = { define, list, all, isEnabled, load, onLoad, setEnabled, gate };
