// Read-only access to Supabase through its REST API (anon key + Row Level Security).

function base() {
  const url = process.env.SUPABASE_URL;
  if (!url) throw new Error('Missing environment variable SUPABASE_URL');
  return `${url.replace(/\/$/, '')}/rest/v1`;
}

function headers(key = process.env.SUPABASE_ANON_KEY) {
  if (!key) throw new Error('Missing environment variable SUPABASE_ANON_KEY');
  return { apikey: key, Authorization: `Bearer ${key}` };
}

async function check(res, what) {
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Supabase ${what} → ${res.status} ${detail.slice(0, 300)}`);
  }
  return res.json();
}

// Hybrid search over handbook_chunks (see supabase/handbook.sql).
// signal (optional) cancels the request, e.g. when the chat's time limit runs out.
export async function searchHandbook(embedding, terms, count = 4, { signal } = {}) {
  const res = await fetch(`${base()}/rpc/match_handbook`, {
    method: 'POST',
    headers: { ...headers(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ query_embedding: embedding, terms, match_count: count }),
    signal,
  });
  return check(res, 'match_handbook');
}

// Calls a Postgres function exposed through the REST API (e.g. log_chat, set_feedback).
export async function rpc(name, args) {
  const res = await fetch(`${base()}/rpc/${name}`, {
    method: 'POST',
    headers: { ...headers(), 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  return check(res, name);
}

// path comes from buildApiPath() and only names whitelisted tables and columns.
export async function queryTable(path, { signal } = {}) {
  const res = await fetch(`${base()}/${path}`, { headers: headers(), signal });
  return check(res, path.split('?')[0]);
}

// ---------- Admin page: requests made as the signed-in admin ----------
// Row Level Security decides what the admin may change (see supabase/admin.sql),
// so these use the anon key plus the admin's own access token, never the service_role key.

export class SupabaseError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function parse(res, what) {
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  if (!res.ok) {
    const code = json?.code || json?.error_code || json?.error || '';
    const message = json?.message || json?.msg || json?.error_description || text.slice(0, 300);
    throw new SupabaseError(res.status, String(code), `Supabase ${what} → ${res.status} ${message}`);
  }
  return json;
}

// Supabase Auth: grant_type "password" ({ email, password }) or "refresh_token" ({ refresh_token })
export async function authToken(grantType, body) {
  const url = process.env.SUPABASE_URL;
  if (!url) throw new Error('Missing environment variable SUPABASE_URL');
  const res = await fetch(`${url.replace(/\/$/, '')}/auth/v1/token?grant_type=${grantType}`, {
    method: 'POST',
    headers: { ...headers(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return parse(res, `auth ${grantType}`);
}

// Supabase Auth: ends this login (scope=local: this browser only), so its refresh token can no longer be used.
export async function authLogout(token) {
  const url = process.env.SUPABASE_URL;
  if (!url) throw new Error('Missing environment variable SUPABASE_URL');
  const res = await fetch(`${url.replace(/\/$/, '')}/auth/v1/logout?scope=local`, {
    method: 'POST',
    headers: { apikey: process.env.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
  });
  return parse(res, 'auth logout');
}

export async function userRequest(token, path, { method = 'GET', body, prefer } = {}) {
  const key = process.env.SUPABASE_ANON_KEY;
  if (!key) throw new Error('Missing environment variable SUPABASE_ANON_KEY');
  const res = await fetch(`${base()}/${path}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return parse(res, `${method} ${path.split('?')[0]}`);
}

// ---------- Admin: PDF files in Storage (bucket "handbook-sources", admins only) ----------
function storageBase() {
  const url = process.env.SUPABASE_URL;
  if (!url) throw new Error('Missing environment variable SUPABASE_URL');
  return `${url.replace(/\/$/, '')}/storage/v1`;
}
const storageHeaders = token => ({ apikey: process.env.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` });
const objectPath = (bucket, path) => `${bucket}/${path.split('/').map(encodeURIComponent).join('/')}`;

// A one-time URL the browser PUTs the file to (the file never passes through Vercel).
export async function storageUploadUrl(token, bucket, path) {
  const res = await fetch(`${storageBase()}/object/upload/sign/${objectPath(bucket, path)}`, {
    method: 'POST', headers: { ...storageHeaders(token), 'Content-Type': 'application/json' }, body: '{}',
  });
  const json = await parse(res, 'storage sign upload');
  return `${storageBase()}${json.url}`;
}

// A link to open the file for one hour.
export async function storageViewUrl(token, bucket, path) {
  const res = await fetch(`${storageBase()}/object/sign/${objectPath(bucket, path)}`, {
    method: 'POST', headers: { ...storageHeaders(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: 3600 }),
  });
  const json = await parse(res, 'storage sign view');
  return `${storageBase()}${json.signedURL}`;
}

export async function storageDownload(token, bucket, path) {
  const res = await fetch(`${storageBase()}/object/authenticated/${objectPath(bucket, path)}`, { headers: storageHeaders(token) });
  if (!res.ok) await parse(res, 'storage download');
  return Buffer.from(await res.arrayBuffer());
}

export async function storageDelete(token, bucket, paths) {
  const res = await fetch(`${storageBase()}/object/${bucket}`, {
    method: 'DELETE', headers: { ...storageHeaders(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: paths }),
  });
  return parse(res, 'storage delete');
}

// Used by scripts/ingest.mjs only (needs the service_role key, never in the browser).
export async function adminRequest(path, { method = 'GET', body, prefer } = {}) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error('Missing environment variable SUPABASE_SERVICE_ROLE_KEY');
  const res = await fetch(`${base()}/${path}`, {
    method,
    headers: {
      ...headers(key),
      'Content-Type': 'application/json',
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Supabase ${method} ${path} → ${res.status} ${detail.slice(0, 300)}`);
  }
  return res.status === 204 ? null : res.text();
}
