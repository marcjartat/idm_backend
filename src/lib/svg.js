const { Parser } = require('htmlparser2');
const { ValidationError } = require('./errors');

// Hochgeladene SVGs bereinigen: nur bekannte Zeichen-Elemente, keine Skripte, keine Ereignisse, nichts von fremden Servern.
// Es wird neu geschrieben (nicht im Text ersetzt), alles Unbekannte fällt samt Inhalt weg.

const ELEMENTS = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'textPath',
  'defs', 'use', 'symbol', 'image', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask', 'pattern', 'marker', 'title', 'desc', 'style',
  'filter', 'feGaussianBlur', 'feOffset', 'feBlend', 'feColorMatrix', 'feFlood', 'feComposite', 'feMerge', 'feMergeNode', 'feMorphology']);
// Hülle weg, Inhalt bleibt
const UNWRAP = new Set(['a', 'switch']);
const MAX_ELEMENTS = 60000;
const MAX_DEPTH = 200;

const esc = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const DATA_IMAGE = /^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+/=\s]+$/i;
/** Enthält nur Verweise innerhalb der Datei: url(#id) */
const localUrls = (s) => !/url\s*\(\s*(?!["']?#)/i.test(s) && !/image-set|src\s*\(|expression|javascript:|@import|-moz-binding|behavior\s*:/i.test(s);

/** Angaben in style="…": einzelne verdächtige fallen weg */
function cleanDeclarations(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').split(';').filter((d) => d.trim() && !d.includes('\\') && localUrls(d)).join(';');
}

/** Inhalt von <style>: ohne Kommentare, @-Regeln und fremde Verweise */
function cleanStylesheet(s) {
  let css = s.replace(/<!--|-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/@import[^;]*;?/gi, '').replace(/:host[^{},]*/gi, '.x').replace(/@font-face\s*\{[^}]*\}/gi, '');
  css = css.replace(/\{([^{}]*)\}/g, (_, body) => `{${cleanDeclarations(body)}}`);
  return css.includes('\\') || !localUrls(css) ? '' : css;
}

function attributes(el, raw) {
  const out = {};
  for (const [name, value] of Object.entries(raw)) {
    if (name === 'inkscape:label' || name === 'serif:id') { if (!out['data-name']) out['data-name'] = value; continue; }
    if (name === 'href' || name === 'xlink:href') {
      if (/^#[^\s"'<>]+$/.test(value.trim()) || (el === 'image' && DATA_IMAGE.test(value.trim()))) out['xlink:href'] = value.trim();
      continue;
    }
    if (name === 'xml:space') { out[name] = value; continue; }
    if (!/^[a-zA-Z][a-zA-Z0-9-]*$/.test(name) || /^on/i.test(name) || name === 'xmlns') continue;
    if (name === 'style') { const s = cleanDeclarations(value); if (s) out.style = s; continue; }
    if (value.includes('\\') || !localUrls(value)) continue;
    out[name] = value;
  }
  return out;
}

const number = (s) => { const m = /^\s*(\d+(?:\.\d+)?)\s*(px)?\s*$/.exec(s || ''); return m ? Number(m[1]) : null; };

/** Sichtbarer Ausschnitt: viewBox, sonst Breite und Höhe */
function viewBoxOf(a) {
  const v = (a.viewBox || '').trim().split(/[\s,]+/).map(Number);
  if (v.length === 4 && v.every(Number.isFinite) && v[2] > 0 && v[3] > 0) return v;
  const w = number(a.width); const h = number(a.height);
  return w && h ? [0, 0, w, h] : null;
}

/** → { svg: bereinigter Text, viewBox: [x, y, breite, höhe] }; ValidationError bei unlesbaren Dateien */
function cleanSvg(buffer) {
  const fail = (m) => { throw new ValidationError({ upload: m }); };
  const source = buffer.toString('utf8').replace(/^\uFEFF/, '');
  if (!/<(\w+:)?svg[\s>]/i.test(source)) fail('Die Datei ist kein lesbares SVG.');
  let out = '';
  let viewBox = null;
  let count = 0;
  let rootDone = false;
  const stack = []; // offene Elemente: { name, mode: 'keep' | 'unwrap' | 'drop' }
  let css = null;
  const dropping = () => stack.length > 0 && stack[stack.length - 1].mode === 'drop';
  const parser = new Parser({
    onopentag(tag, raw) {
      const name = tag.replace(/^svg:/, '');
      count += 1;
      if (count > MAX_ELEMENTS || stack.length > MAX_DEPTH) fail('Das SVG ist zu umfangreich. Bitte vereinfachen Sie es.');
      if (dropping()) { stack.push({ name, mode: 'drop' }); return; }
      if (!stack.length) {
        if (name !== 'svg' || rootDone) { stack.push({ name, mode: 'drop' }); return; }
        rootDone = true;
        viewBox = viewBoxOf(raw);
        if (!viewBox) fail('Dem SVG fehlen Maße (viewBox oder Breite und Höhe).');
        const a = attributes(name, raw);
        for (const k of ['width', 'height', 'viewBox', 'preserveAspectRatio', 'x', 'y']) delete a[k];
        out += `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="${viewBox.join(' ')}" width="${viewBox[2]}" height="${viewBox[3]}"${write(a)}>`;
        stack.push({ name, mode: 'keep' });
        return;
      }
      if (UNWRAP.has(name)) { stack.push({ name, mode: 'unwrap' }); return; }
      if (!ELEMENTS.has(name)) { stack.push({ name, mode: 'drop' }); return; }
      if (name === 'style') { css = ''; stack.push({ name, mode: 'keep' }); return; }
      out += `<${name}${write(attributes(name, raw))}>`;
      stack.push({ name, mode: 'keep' });
    },
    ontext(t) {
      if (!stack.length || dropping()) return;
      if (css !== null) css += t; else out += esc(t);
    },
    onclosetag() {
      const el = stack.pop();
      if (!el || el.mode !== 'keep') return;
      if (el.name === 'style') { out += `<style>${esc(cleanStylesheet(css || ''))}</style>`; css = null; return; }
      out += `</${el.name}>`;
    },
  }, { xmlMode: true, decodeEntities: true });
  parser.write(source);
  parser.end();
  if (!rootDone) fail('Die Datei ist kein lesbares SVG.');
  return { svg: out, viewBox };
}

const write = (a) => Object.entries(a).map(([k, v]) => ` ${k}="${esc(v)}"`).join('');

module.exports = { cleanSvg };
