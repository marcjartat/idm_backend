// GET /api/config: öffentliche Angaben der Instanz für eigene Frontends.
// Sprache über ?lang (nur aktive Sprachen). Texte steuern Module über lib/public-config bei
// (site-content: texts, links, contact, site_name). Nichts Geheimes hier ausgeben.
const express = require('express');
const config = require('../../config');
const i18n = require('../../lib/i18n');
const modules = require('../../lib/modules');
const publicConfig = require('../../lib/public-config');
const { asyncHandler } = require('../../lib/errors');

const router = express.Router();

router.get('/', asyncHandler(async (req, res) => {
  const lang = i18n.pick(req.lang);
  let name = null;
  if (modules.isEnabled('messages')) {
    const s = await require('../messages/messages.service').getSettings();
    name = (s && s.sender_name) || null;
  }
  const extra = await publicConfig.collect(lang);
  const site = require('../site-content/site-content.service');
  res.json({
    data: {
      name, // Name der Instanz (Absender aus Nachrichten › Absender und Layout), sonst null
      lang,
      languages: i18n.all().filter((l) => i18n.isActive(l.code)).map((l) => ({ code: l.code, label: l.native, main: l.main })),
      currency: config.currency,
      // Wie beim Buchen: Links terms/privacy aus Texte und Links, sonst .env
      terms_url: (await site.linkUrl('terms', lang)) || config.booking.termsUrl,
      privacy_url: (await site.linkUrl('privacy', lang)) || config.booking.privacyUrl,
      modules: modules.list().filter((m) => m.enabled).map((m) => m.name),
      ...extra,
    },
  });
}));

module.exports = router;
