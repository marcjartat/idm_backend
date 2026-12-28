const db = require('../../db/pool');

/* ---------- Vorlagen ---------- */

/** { key: geänderte Vorlage } */
async function templates() {
  const [rows] = await db.query(
    `SELECT t.*, u.name AS updated_by_name FROM message_templates t LEFT JOIN users u ON u.id = t.updated_by_user_id`);
  return Object.fromEntries(rows.map((r) => [r.template_key, { ...r, attach_pdf: !!r.attach_pdf, is_active: !!r.is_active }]));
}

async function saveTemplate(key, v, userId) {
  await db.query(
    `INSERT INTO message_templates (template_key, subject, body, attach_pdf, is_active, updated_by_user_id) VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE subject = VALUES(subject), body = VALUES(body), attach_pdf = VALUES(attach_pdf),
       is_active = VALUES(is_active), updated_by_user_id = VALUES(updated_by_user_id)`,
    [key, v.subject, v.body, v.attach_pdf ? 1 : 0, v.is_active ? 1 : 0, userId]);
}

async function deleteTemplate(key) {
  await db.query('DELETE FROM message_templates WHERE template_key = ?', [key]);
}

/** Eigene Übersetzungen der Vorlagen → { <key>: { <lang>: { subject, body, updated_at, updated_by_name } } } */
async function templateTranslations() {
  const [rows] = await db.query(
    `SELECT t.*, u.name AS updated_by_name FROM message_template_translations t LEFT JOIN users u ON u.id = t.updated_by_user_id`);
  const out = {};
  for (const r of rows) (out[r.template_key] ||= {})[r.lang] = r;
  return out;
}

async function saveTemplateTranslation(key, lang, v, userId) {
  await db.query(
    `INSERT INTO message_template_translations (template_key, lang, subject, body, updated_by_user_id) VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE subject = VALUES(subject), body = VALUES(body), updated_by_user_id = VALUES(updated_by_user_id)`,
    [key, lang, v.subject, v.body, userId]);
}

async function deleteTemplateTranslation(key, lang) {
  await db.query('DELETE FROM message_template_translations WHERE template_key = ? AND lang = ?', [key, lang]);
}

/* ---------- Einstellungen ---------- */

async function settings() {
  const [[r]] = await db.query('SELECT * FROM message_settings WHERE id = 1');
  return r || {};
}

const SETTING_FIELDS = ['sender_name', 'reply_to', 'staff_email', 'reminder_days', 'address', 'footer', 'logo_file_id'];

async function saveSettings(v, userId) {
  const keys = SETTING_FIELDS.filter((k) => v[k] !== undefined);
  await db.query(
    `INSERT INTO message_settings (id, ${keys.join(', ')}, updated_by_user_id) VALUES (1, ${keys.map(() => '?').join(', ')}, ?)
     ON DUPLICATE KEY UPDATE ${keys.map((k) => `${k} = VALUES(${k})`).join(', ')}, updated_by_user_id = VALUES(updated_by_user_id)`,
    [...keys.map((k) => v[k]), userId]);
}

module.exports = {
  templates, saveTemplate, deleteTemplate, templateTranslations, saveTemplateTranslation, deleteTemplateTranslation, settings, saveSettings,
};
