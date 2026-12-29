// Suche unter „Texte und Links“: Textbausteine, Links, Seitenname und Kontakt in allen Sprachen, dazu die Oberflächentexte
// aus „Übersetzungen“ (Beschriftungen, Hinweise, Meldungen), weil man einem Satz auf der Webseite nicht ansieht, woher er kommt.
const service = require('./site-content.service');
const i18n = require('../../lib/i18n');
const { search } = require('../../lib/text-search');

const MAX_UI = 20;

/** Feld auf Deutsch und in allen anderen Sprachen */
const inLangs = (label, base, trs, field, html = false) => [{ label, lang: i18n.MAIN, text: base, html },
  ...i18n.others().map((l) => ({ label, lang: l, text: trs && trs[l] && trs[l][field], html }))];

/** ui: auch Oberflächentexte durchsuchen → { q, hits, similar, ui: { hits, more } } */
async function find(q, { ui = false } = {}) {
  const [s, texts, links] = await Promise.all([service.getSettings(), service.listTexts(), service.listLinks()]);
  const [textTr, linkTr, settingsTr] = await Promise.all([
    service.trText.html.allFor(texts.map((t) => t.id)), service.trLink.allFor(links.map((l) => l.id)), service.trSettings.of(1)]);
  const items = [
    ...texts.map((t) => ({ kind: 'Text', name: t.label, key: t.text_key, url: `/admin/site-content/texts/${t.id}`, fields: [
      ...inLangs('Text', t.body, textTr[t.id], 'body', t.text_format !== 'plain'),
      { label: 'Bezeichnung', text: t.label }, { label: 'Schlüssel', text: t.text_key }, { label: 'Hinweis', text: t.note }] })),
    ...links.map((l) => ({ kind: 'Link', name: l.label, key: l.link_key, url: `/admin/site-content/links/${l.id}`, fields: [
      ...inLangs('Bezeichnung', l.label, linkTr[l.id], 'label'), ...inLangs('Adresse', l.url, linkTr[l.id], 'url'), { label: 'Schlüssel', text: l.link_key }] })),
    { kind: 'Einstellung', name: 'Seitenname und allgemeiner Kontakt', key: null, url: '/admin/site-content#seitenname', fields: [
      ...inLangs('Seitenname', s.site_name, settingsTr, 'site_name'), ...inLangs('Kontakt: Name', s.contact_name, settingsTr, 'contact_name'),
      { label: 'E-Mail', text: s.contact_email }, { label: 'Telefon', text: s.contact_phone }] },
  ];
  const own = search(q, items);
  const langs = i18n.active();
  const uiFound = ui ? search(q, i18n.entries(langs).map((r) => ({ kind: 'Übersetzung', name: r.values[i18n.MAIN].value, key: r.key,
    url: `/admin/translations?q=${encodeURIComponent(r.key)}`, fields: langs.map((l) => ({ label: 'Text', lang: l, text: r.values[l].value })) }))) : { hits: [], similar: false };
  // Ein genauer Treffer auf einer Seite macht nur ähnliche auf der anderen überflüssig
  const exact = [own, uiFound].some((r) => r.hits.length && !r.similar);
  const clean = (r) => (exact && r.similar ? [] : r.hits);
  return { q, hits: clean(own), ui: clean(uiFound).slice(0, MAX_UI), uiMore: Math.max(0, clean(uiFound).length - MAX_UI), similar: !exact };
}

module.exports = { find };
