// Mailversand über Microsoft Graph (Microsoft 365). Die App meldet sich als registrierte Anwendung an
// (Client Credentials: Mandant, Anwendungs-ID, Geheimnis), ohne Benutzer und ohne Postfach-Passwort.
// Das Token holt sich die App selbst und verwendet es bis kurz vor Ablauf. Verschickt wird die fertige Mail (MIME),
// also mit denselben Kopfzeilen, Anhängen und eingebetteten Bildern wie bei SMTP.

const LOGIN = 'https://login.microsoftonline.com';
const GRAPH = 'https://graph.microsoft.com';
const TIMEOUT_MS = 30000;
const EARLY_MS = 5 * 60 * 1000; // Token so lange vor Ablauf erneuern

const fail = (message, more = {}) => Object.assign(new Error(message), { source: 'graph', ...more });

// Bekannte Fehler bei der Anmeldung (AADSTS-Nummern)
const LOGIN_ERRORS = {
  7000222: 'Das Geheimnis (Client Secret) ist abgelaufen. Bitte ein neues erstellen lassen und unter Mailversand eintragen.',
  7000215: 'Das Geheimnis (Client Secret) stimmt nicht. Gebraucht wird der „Wert“, nicht die „Geheimnis-ID“.',
  700016: 'Die Anwendungs-ID gibt es in diesem Mandanten nicht.',
  900023: 'Die Mandanten-ID stimmt nicht.',
  90002: 'Den Mandanten gibt es nicht. Bitte die Mandanten-ID prüfen.',
};

async function call(url, options, what) {
  try {
    return await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    const cause = err.cause && (err.cause.code || err.cause.message);
    throw fail(`${what} nicht erreichbar${err.name === 'TimeoutError' ? ' (Zeitüberschreitung)' : ''}. Der Server muss ${new URL(url).host} über HTTPS erreichen.${cause ? ` (${cause})` : ''}`);
  }
}

function loginError(status, json) {
  const text = String(json.error_description || json.error || '').split(/[\r\n]/)[0];
  const code = Number((/AADSTS(\d+)/.exec(text) || [])[1]) || null;
  return fail(LOGIN_ERRORS[code] ? `${LOGIN_ERRORS[code]} (AADSTS${code})` : `Anmeldung bei Microsoft abgelehnt (${status}): ${text.slice(0, 250)}`, { status });
}

function sendError(res, json) {
  const code = (json.error && json.error.code) || '';
  const detail = `(${res.status}${code ? ` ${code}` : ''})`;
  const text = String((json.error && json.error.message) || '').replace(/\s+/g, ' ').slice(0, 250);
  if (res.status === 403) return fail(`Die App darf nicht aus diesem Postfach senden. Der Betreiber muss ihr „Application Mail.Send“ für die Absenderadresse geben; neue Rechte greifen erst nach einiger Zeit. ${detail}`, { status: 403 });
  if (res.status === 404) return fail(`Zur Absenderadresse gibt es bei Microsoft 365 kein Postfach. ${detail}`, { status: 404 });
  if (res.status === 413) return fail(`Die Mail ist samt Anhängen zu groß für Microsoft Graph. ${detail}`, { status: 413, permanent: true });
  if (res.status === 429) return fail(`Microsoft begrenzt gerade die Zahl der Mails. ${detail}`, { status: 429 });
  return fail(`Microsoft Graph hat die Mail nicht angenommen ${detail}: ${text}`, { status: res.status, permanent: res.status === 400 });
}

/** graph: { tenant, clientId, secret } → { token(), send(from, mime) } */
function create({ tenant, clientId, secret }) {
  let cached = null; // { value, until }
  let pending = null; // gleichzeitige Mails holen das Token nur einmal

  async function fetchToken() {
    if (!secret) throw fail('Das Geheimnis (Client Secret) fehlt. Bitte unter Mailversand eintragen.');
    const res = await call(`${LOGIN}/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: secret, scope: `${GRAPH}/.default` }),
    }, 'Die Anmeldung bei Microsoft ist');
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.access_token) throw loginError(res.status, json);
    cached = { value: json.access_token, until: Date.now() + Number(json.expires_in || 3600) * 1000 - EARLY_MS };
    return cached.value;
  }

  function token() {
    if (cached && cached.until > Date.now()) return Promise.resolve(cached.value);
    if (!pending) pending = fetchToken().finally(() => { pending = null; });
    return pending;
  }

  async function send(from, mime) {
    const body = mime.toString('base64');
    for (let attempt = 1; ; attempt += 1) {
      const res = await call(`${GRAPH}/v1.0/users/${encodeURIComponent(from)}/sendMail`, {
        method: 'POST', headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'text/plain' }, body,
      }, 'Microsoft Graph ist');
      if (res.ok) return;
      const json = await res.json().catch(() => ({}));
      if (res.status === 401) {
        cached = null; // Token widerrufen oder abgelaufen: einmal mit neuem Token
        if (attempt === 1) continue;
      }
      throw sendError(res, json);
    }
  }

  return { token, send };
}

module.exports = { create };
