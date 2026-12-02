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
export async function searchHandbook(embedding, terms, count = 4) {
  const res = await fetch(`${base()}/rpc/match_handbook`, {
    method: 'POST',
    headers: { ...headers(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ query_embedding: embedding, terms, match_count: count }),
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
export async function queryTable(path) {
  const res = await fetch(`${base()}/${path}`, { headers: headers() });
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
