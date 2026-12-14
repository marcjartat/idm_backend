const https = require('https');
const http = require('http');

// Kleiner HTTP-Client für Anbieter-Schnittstellen (entstanden unter Node 16, das noch kein fetch hatte).
// request({ method, url, headers, json, form, raw, auth: { user, pass } | bearer, timeoutMs })  raw: fertiger Text (Content-Type in headers) → { status, headers, body, json }

class HttpError extends Error {
  constructor(message, { status = null, body = null } = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

/** Formular-Kodierung mit verschachtelten Schlüsseln (a[b][0][c]=…), wie Stripe sie erwartet */
function formEncode(obj, prefix = null, out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v == null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') formEncode(v, key, out);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return out.join('&');
}

function request({ method = 'GET', url, headers = {}, json, form, raw, auth, bearer, timeoutMs = 20000 }) {
  const u = new URL(url);
  const h = { Accept: 'application/json', ...headers };
  let body = null;
  if (json !== undefined) { body = JSON.stringify(json); h['Content-Type'] = 'application/json'; }
  else if (form !== undefined) { body = typeof form === 'string' ? form : formEncode(form); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  else if (raw !== undefined) body = String(raw);
  if (body != null) h['Content-Length'] = Buffer.byteLength(body);
  if (auth) h.Authorization = `Basic ${Buffer.from(`${auth.user}:${auth.pass || ''}`).toString('base64')}`;
  if (bearer) h.Authorization = `Bearer ${bearer}`;
  const lib = u.protocol === 'http:' ? http : https;
  return new Promise((resolve, reject) => {
    const req = lib.request(u, { method, headers: h, timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = null;
        try { parsed = text ? JSON.parse(text) : null; } catch (err) { parsed = null; }
        resolve({ status: res.statusCode, headers: res.headers, body: text, json: parsed });
      });
    });
    req.on('timeout', () => req.destroy(new HttpError(`Zeitüberschreitung bei ${u.host}`)));
    req.on('error', (err) => reject(err instanceof HttpError ? err : new HttpError(`Verbindung zu ${u.host} fehlgeschlagen: ${err.message}`)));
    if (body != null) req.write(body);
    req.end();
  });
}

/** Wie request, wirft aber bei Status ab 400 (Meldung aus der Antwort, gekürzt) */
async function requestOk(opts, describe = (r) => (r.json && (r.json.message || (r.json.error && (r.json.error.message || r.json.error)) || r.json.detail)) || r.body) {
  const r = await request(opts);
  if (r.status >= 400) {
    const msg = describe(r);
    throw new HttpError(`HTTP ${r.status}: ${String(typeof msg === 'object' ? JSON.stringify(msg) : msg).slice(0, 300)}`, { status: r.status, body: r.body });
  }
  return r;
}

module.exports = { request, requestOk, formEncode, HttpError };
