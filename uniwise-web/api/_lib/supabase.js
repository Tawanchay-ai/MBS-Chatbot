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
