import crypto from 'node:crypto';

/**
 * Utilidades del flujo OAuth 2.0 / OpenID Connect de Google.
 * Los secretos viven solo en el servidor: el navegador nunca los recibe.
 */

export const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo';

/** Correo autorizado del propietario por defecto. */
export const DEFAULT_OWNER_EMAIL = 'wandermorales20@gmail.com';

/** Lee la configuración desde el entorno en cada petición (permite probarla). */
export function googleConfig(env = process.env) {
  return {
    clientId: String(env.GOOGLE_CLIENT_ID ?? '').trim(),
    clientSecret: String(env.GOOGLE_CLIENT_SECRET ?? '').trim(),
    redirectUri: String(env.GOOGLE_REDIRECT_URI ?? '').trim(),
    ownerEmail: String(env.OWNER_EMAIL ?? DEFAULT_OWNER_EMAIL).trim().toLowerCase(),
    setupKey: String(env.FOUNDER_SETUP_KEY ?? ''),
  };
}

export const isGoogleConfigured = (config) => Boolean(config.clientId && config.clientSecret);

/** Protocolo real de la petición detrás del proxy de hosting. */
export function forwardedProto(req) {
  const forwarded = String(req.get('x-forwarded-proto') ?? '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (forwarded === 'https' || forwarded === 'http') return forwarded;
  return req.secure ? 'https' : 'http';
}

/** URL de retorno registrada en Google Cloud. */
export function redirectUriFor(req, config) {
  if (config.redirectUri) return config.redirectUri;
  return `${forwardedProto(req)}://${req.get('host')}/api/auth/google/callback`;
}

export function buildAuthorizeUrl({ config, redirectUri, state }) {
  const url = new URL(GOOGLE_AUTHORIZE_URL);
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', state);
  url.searchParams.set('access_type', 'online');
  url.searchParams.set('prompt', 'select_account');
  return url.toString();
}

/** Canjea el código de autorización por el id_token de Google. */
export async function exchangeCodeForIdToken({ fetchImpl = fetch, config, code, redirectUri }) {
  const response = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }).toString(),
  });
  if (!response.ok) throw new Error('google_token_exchange_failed');
  const payload = await response.json();
  if (!payload?.id_token) throw new Error('google_missing_id_token');
  return String(payload.id_token);
}

/**
 * Valida el id_token con el endpoint de Google y devuelve la identidad verificada.
 * Comprueba emisor, audiencia (nuestro client_id) y que el correo esté verificado.
 */
export async function fetchGoogleIdentity({ fetchImpl = fetch, idToken, clientId }) {
  const url = `${GOOGLE_TOKENINFO_URL}?id_token=${encodeURIComponent(idToken)}`;
  const response = await fetchImpl(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('google_token_invalid');
  const payload = await response.json();

  const issuer = String(payload?.iss ?? '');
  if (issuer !== 'accounts.google.com' && issuer !== 'https://accounts.google.com') {
    throw new Error('google_bad_issuer');
  }
  if (String(payload?.aud ?? '') !== String(clientId)) throw new Error('google_bad_audience');

  const emailVerified = payload?.email_verified === true || payload?.email_verified === 'true';
  const email = String(payload?.email ?? '').trim().toLowerCase();
  const sub = String(payload?.sub ?? '').trim();
  if (!email || !sub) throw new Error('google_incomplete_identity');
  if (!emailVerified) throw new Error('google_email_not_verified');

  return {
    sub,
    email,
    emailVerified,
    name: String(payload?.name ?? '').trim(),
    picture: String(payload?.picture ?? '').trim(),
  };
}

export const randomState = () => crypto.randomBytes(24).toString('base64url');

/** Comparación en tiempo constante para claves y tokens. */
export function safeEqual(left, right) {
  const a = Buffer.from(String(left ?? ''));
  const b = Buffer.from(String(right ?? ''));
  if (!a.length || !b.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
